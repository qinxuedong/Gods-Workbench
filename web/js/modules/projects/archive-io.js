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

/** 单项目归档导出与工作区导入 */
(function (global) {
  'use strict';
  const gw = (global.GW = global.GW || {});
  const registry = (gw._projectsModules = gw._projectsModules || {});
  registry.createArchiveIo = function createArchiveIo(ctx) {
    const { shared } = ctx;
    const { extractErrorMessage, showToast } = shared;
  // 单项目归档打包 & 从项目目录离线导入恢复模态控制器
  // -------------------------------------------------------------------------
  let _archivePackageSessionToken = 0;
  let _archivePackageProjectId = '';
  let _importWorkspaceSessionToken = 0;

  function _setModalStatus(elId, message, kind = 'info') {
    const el = document.getElementById(elId);
    if (!el) return;
    el.textContent = message || '';
    el.classList.add('gw-archive-status');
    el.classList.toggle('hidden', !message);
    el.dataset.statusKind = kind;
    if (el.style) {
      el.style.color = '';
      el.style.backgroundColor = '';
      el.style.borderColor = '';
      el.style.borderWidth = '';
      el.style.borderStyle = '';
    }
  }

  function openArchivePackageModal(projectId, projectName) {
    _archivePackageSessionToken += 1;
    _archivePackageProjectId = String(projectId || '').trim();
    const modal = document.getElementById('archivePackageModal');
    const label = document.getElementById('archivePackageTargetLabel');
    const checkbox = document.getElementById('archiveIncludeExternalRefs');
    const submitBtn = document.getElementById('archivePackageSubmitBtn');
    if (label) label.textContent = `项目：${projectName || _archivePackageProjectId}`;
    if (checkbox) checkbox.checked = false;
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = '开始打包';
    }
    _setModalStatus('archivePackageStatus', '');
    if (modal) modal.classList.add('open');
  }

  function closeArchivePackageModal() {
    _archivePackageSessionToken += 1;
    const modal = document.getElementById('archivePackageModal');
    const submitBtn = document.getElementById('archivePackageSubmitBtn');
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = '开始打包';
    }
    if (modal) modal.classList.remove('open');
  }

  async function handleExportProjectArchive(event) {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    const projectId = _archivePackageProjectId;
    if (!projectId) return false;
    const checkbox = document.getElementById('archiveIncludeExternalRefs');
    const submitBtn = document.getElementById('archivePackageSubmitBtn');
    if (submitBtn && submitBtn.disabled) return false;
    const includeExternal = Boolean(checkbox && checkbox.checked);
    const token = ++_archivePackageSessionToken;

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '打包中...';
    }
    _setModalStatus('archivePackageStatus', includeExternal ? '正在收集外部引用并打包归档...' : '正在打包项目工作区...', 'info');

    try {
      const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)(`/api/projects/${encodeURIComponent(projectId)}/archive`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ include_external_references: includeExternal }),
      });
      if (token !== _archivePackageSessionToken) return false;
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        const detail = (errBody && errBody.detail) || {};
        const msg = detail.message || `打包失败（HTTP ${res.status}）`;
        _setModalStatus('archivePackageStatus', msg, 'error');
        showToast(msg, 'error');
        return false;
      }
      const data = await res.json();
      if (token !== _archivePackageSessionToken) return false;
      const summary = `打包完成：${data.archive_filename || 'archive.zip'}（共 ${data.file_count ?? 0} 个文件，收集外部引用 ${data.collected_count ?? 0} 项）`;
      _setModalStatus('archivePackageStatus', summary, 'success');
      showToast(summary, 'success');
      return true;
    } catch (err) {
      if (token !== _archivePackageSessionToken) return false;
      const msg = (err && err.message) ? `打包失败：${err.message}` : '打包请求失败，请稍后重试';
      _setModalStatus('archivePackageStatus', msg, 'error');
      showToast(msg, 'error');
      return false;
    } finally {
      if (token === _archivePackageSessionToken && submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = '开始打包';
      }
    }
  }

  function openImportWorkspaceModal() {
    _importWorkspaceSessionToken += 1;
    const modal = document.getElementById('importWorkspaceModal');
    const dirInput = document.getElementById('importWorkspaceDirInput');
    const submitBtn = document.getElementById('importWorkspaceSubmitBtn');
    const errRadio = document.querySelector('input[name="importConflictPolicy"][value="error"]');
    if (dirInput) dirInput.value = '';
    if (errRadio) errRadio.checked = true;
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = '开始导入';
    }
    _setModalStatus('importWorkspaceStatus', '');
    if (modal) modal.classList.add('open');
  }

  function closeImportWorkspaceModal() {
    _importWorkspaceSessionToken += 1;
    const modal = document.getElementById('importWorkspaceModal');
    const submitBtn = document.getElementById('importWorkspaceSubmitBtn');
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = '开始导入';
    }
    if (modal) modal.classList.remove('open');
  }

  async function handleImportWorkspace(event) {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    const dirInput = document.getElementById('importWorkspaceDirInput');
    const submitBtn = document.getElementById('importWorkspaceSubmitBtn');
    if (submitBtn && submitBtn.disabled) return false;
    const sourceDir = String(dirInput ? dirInput.value : '').trim();
    if (!sourceDir) {
      _setModalStatus('importWorkspaceStatus', '请填写待导入的项目目录路径', 'error');
      return false;
    }
    const checkedPolicy = document.querySelector('input[name="importConflictPolicy"]:checked');
    const onConflict = checkedPolicy && checkedPolicy.value === 'new_id' ? 'new_id' : 'error';
    const token = ++_importWorkspaceSessionToken;

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '导入中...';
    }
    _setModalStatus('importWorkspaceStatus', '正在校验 project.manifest.json 并恢复项目...', 'info');

    let importedProject = null;
    try {
      const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)('/api/projects/import-workspace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source_dir: sourceDir, on_conflict: onConflict }),
      });
      if (token !== _importWorkspaceSessionToken) return false;
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        const detail = (errBody && errBody.detail) || {};
        const msg = detail.message || `导入失败（HTTP ${res.status}）`;
        _setModalStatus('importWorkspaceStatus', msg, 'error');
        showToast(msg, 'error');
        return false;
      }
      const data = await res.json();
      if (token !== _importWorkspaceSessionToken) return false;
      importedProject = data.project || {};
      const okMsg = `导入成功：${importedProject.name || importedProject.project_id || ''}（恢复资产 ${data.imported_asset_count ?? 0} 项）`;
      _setModalStatus('importWorkspaceStatus', okMsg, 'success');
      showToast(okMsg, 'success');
      try {
        await ctx.load();
      } catch (_refreshErr) {
        if (token === _importWorkspaceSessionToken) {
          _setModalStatus('importWorkspaceStatus', `${okMsg}；列表刷新失败，请手动刷新页面。`, 'success');
        }
      }
      return true;
    } catch (err) {
      if (token !== _importWorkspaceSessionToken) return false;
      const msg = (err && err.message) ? `导入失败：${err.message}` : '导入请求失败，请稍后重试';
      _setModalStatus('importWorkspaceStatus', msg, 'error');
      showToast(msg, 'error');
      return false;
    } finally {
      if (token === _importWorkspaceSessionToken && submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = '开始导入';
      }
    }
  }
    return { openArchivePackageModal, closeArchivePackageModal, handleExportProjectArchive, openImportWorkspaceModal, closeImportWorkspaceModal, handleImportWorkspace };
  };
})(window);
