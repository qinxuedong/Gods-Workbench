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

/**
 * C4-AC5b「未归属」收件箱：GET /api/assets/unassigned 只返回当前账户自己的无项目资产；
 * 无主资产只出现在管理员收件箱，后端标 source_unknown/origin_label。
 * 「移入项目」POST /api/assets/{asset_id}/move-to-project {project_id, expected_asset_version}。
 * expected_asset_version 取该条目的 asset_version（资产自身版本 CAS，其他资产变动不再冲突）。
 * 409 VERSION_CONFLICT（detail.asset_id）：重新读取该条目最新 asset_version，仍未归属则自动重试一次；
 * 409 ASSET_ALREADY_ASSIGNED：刷新列表并提示。匿名/无权（401/403）不显示入口。
 */
window.GWAssetJobStatus = (() => {
  'use strict';
  const NEXT_ACTION_LABEL = Object.freeze({
    poll_job: '等待任务状态更新',
    resume_index: '恢复索引任务',
    review_result: '查看索引结果',
    retry_index: '修复来源后重试索引',
    reconcile_index_job: '人工核对索引任务',
  });

  function escapeText(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[ch]));
  }

  function view(job = {}) {
    const status = String(job.status || 'unknown').trim().toLowerCase();
    const errorCode = String(job.error_code || '').trim();
    if (status === 'succeeded') return {status, kind: '', dataStatus: 'ok', label: '索引已完成', nextAction: 'review_result', resultUnknown: false, errorCode, message: '索引已完成'};
    if (status === 'queued' || status === 'running') return {status, kind: 'pending', dataStatus: 'degraded', label: status === 'queued' ? '索引排队中' : '索引执行中', nextAction: 'poll_job', resultUnknown: false, errorCode, message: status === 'queued' ? '索引排队中' : '索引执行中'};
    if (status === 'paused') return {status, kind: 'blocked', dataStatus: 'degraded', label: '索引已暂停', nextAction: 'resume_index', resultUnknown: false, errorCode, message: '索引已暂停'};
    if (status === 'failed') {
      const message = errorCode ? `索引失败：${errorCode}` : '索引失败';
      return {status, kind: 'degraded', dataStatus: 'degraded', label: '索引失败', nextAction: 'retry_index', resultUnknown: false, errorCode, message};
    }
    if (status === 'cancelled') return {status, kind: 'degraded', dataStatus: 'degraded', label: '索引已取消', nextAction: 'retry_index', resultUnknown: false, errorCode, message: '索引已取消'};
    if (status === 'interrupted') {
      const message = errorCode ? `索引中断，结果未知：${errorCode}` : '索引中断，结果未知';
      return {status, kind: 'unknown', dataStatus: 'degraded', label: '索引中断，结果未知', nextAction: 'reconcile_index_job', resultUnknown: true, errorCode, message};
    }
    return {status: 'unknown', kind: 'unknown', dataStatus: 'degraded', label: '索引状态未知', nextAction: 'reconcile_index_job', resultUnknown: true, errorCode, message: '索引状态未知'};
  }

  function render(job) {
    const result = view(job);
    const degradation = result.kind ? ` data-gw-degradation="${result.kind}"` : '';
    return `<div role="status" data-asset-job-status="${escapeText(result.status)}"${degradation}><strong>${escapeText(result.message)}</strong><span>下一步：${escapeText(NEXT_ACTION_LABEL[result.nextAction] || result.nextAction)}</span></div>`;
  }

  return Object.freeze({view, render});
})();

window.GWUnassignedInbox = (() => {
  'use strict';
  const INBOX = '/api/assets/unassigned';
  let snapshot = {assets: [], revision: null, total: 0};
  let projects = [];
  let busy = false;

  async function request(url, options = {}) {
    const res = await fetch(url, {credentials: 'same-origin', ...options});
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const detail = data?.detail || {};
      const error = new Error(detail.message || `请求失败 (${res.status})`);
      error.status = res.status; error.code = detail.code;
      throw error;
    }
    return data;
  }

  /** 来源未知只信后端 source_unknown（无主资产，仅管理员收件箱可见），前端不做推断。 */
  function sourceUnknown(asset) { return asset?.source_unknown === true; }

  async function load() {
    const data = await request(`${INBOX}?limit=500`);
    snapshot = {assets: Array.isArray(data.assets) ? data.assets : (data.items || []), revision: data.revision, total: Number(data.total) || 0};
    return snapshot;
  }

  async function loadProjects() {
    const data = await request('/api/asset-registry/projects?archived=false');
    projects = (data.projects || []).filter(p => p && p.project_id && !p.archived_at && !p.deleted_at);
    return projects;
  }

  function entry() { return document.getElementById('btnUnassignedInbox'); }

  // 【QIN-680】未归属入口已迁到外壳左栏页脚；显隐/角标从隐藏源同步到可见入口（可选链兼容旧 harness）。
  function shellUnassignedEntry() { try { return document.querySelector?.('[data-vault-shell-unassigned]') || null; } catch (_) { return null; } }
  function syncToolbarEntry(button = entry()) {
    const toolbarButton = shellUnassignedEntry();
    if (!button || !toolbarButton) return;
    toolbarButton.style.display = button.style.display === 'none' ? 'none' : '';
    const count = button.querySelector('[data-unassigned-count]')?.textContent || '';
    const toolbarCount = toolbarButton.querySelector('[data-unassigned-count]');
    if (toolbarCount) toolbarCount.textContent = count;
    const failed = button.dataset?.unassignedLoadState === 'error';
    toolbarButton.title = '未归属'; toolbarButton.setAttribute('aria-label', failed ? '未归属资产暂时无法读取，点击重试' : '未归属资产'); // 【QIN-680 r2】AC6：悬停 title 固定短词，失败原因由 aria-label 承担
    if (button.dataset?.unassignedLoadState) toolbarButton.dataset.unassignedLoadState = button.dataset.unassignedLoadState;
    else delete toolbarButton.dataset.unassignedLoadState;
    failed ? toolbarButton.setAttribute('aria-describedby', 'unassignedInboxEntryStatus') : toolbarButton.removeAttribute('aria-describedby');
  }

  function clearEntryError(button) {
    document.getElementById('unassignedInboxEntryStatus')?.remove();
    button?.removeAttribute('aria-describedby');
    if (button?.dataset) delete button.dataset.unassignedLoadState;
  }

  function showEntryError(button) {
    let status = document.getElementById('unassignedInboxEntryStatus');
    if (!status) {
      status = document.createElement('div');
      status.id = 'unassignedInboxEntryStatus';
      status.dataset.unassignedEntryStatus = 'true';
      status.setAttribute('role', 'status');
      status.setAttribute('aria-live', 'polite');
      status.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 8px;color:#fbbf24;font-size:var(--gw-type-body-sm, 12px);';
      (shellUnassignedEntry() || button).insertAdjacentElement('afterend', status);
    }
    status.innerHTML = '<span>未归属资产暂时无法读取。</span><button type="button" class="hw-btn btn-size-sm" data-unassigned-retry>重试</button>';
    status.querySelector('[data-unassigned-retry]').addEventListener('click', async event => {
      event.currentTarget.disabled = true;
      await refreshEntry();
    });
    button.setAttribute('aria-describedby', status.id);
    if (button.dataset) button.dataset.unassignedLoadState = 'error';
  }

  async function refreshEntry() {
    const button = entry();
    if (!button) return 'missing';
    try {
      await load();
      clearEntryError(button);
      button.style.display = '';
      const count = button.querySelector('[data-unassigned-count]');
      if (count) count.textContent = String(snapshot.total);
      if (button.dataset) button.dataset.unassignedLoadState = 'ready';
      syncToolbarEntry(button);
      return 'shown';
    } catch (error) {
      if (error.status === 401 || error.status === 403) {
        clearEntryError(button);
        button.style.display = 'none';
        syncToolbarEntry(button);
        return 'hidden';
      }
      button.style.display = '';
      showEntryError(button);
      syncToolbarEntry(button);
      return 'error';
    }
  }

  function notify(message, isError = false) {
    const status = document.getElementById('unassignedInboxStatus');
    if (status) { status.textContent = message; status.dataset.error = isError ? 'true' : 'false'; }
    if (typeof window.showWorkbenchToast === 'function') window.showWorkbenchToast(message, isError, '', null, 5000);
  }

  function escapeText(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[ch]));
  }

  function render() {
    const dialog = document.getElementById('unassignedInboxDialog');
    const list = dialog?.querySelector('[data-unassigned-list]');
    if (!list) return;
    const options = projects.map(p => `<option value="${escapeText(p.project_id)}">${escapeText(p.name || p.project_id)}</option>`).join('');
    list.innerHTML = snapshot.assets.length ? snapshot.assets.map(asset => `
      <li class="unassigned-inbox-row" data-asset-id="${escapeText(asset.asset_id)}">
        <div class="unassigned-inbox-row-main"><span class="unassigned-inbox-name" title="${escapeText(asset.asset_id)}">${escapeText(asset.name || asset.asset_id)}</span>
        ${sourceUnknown(asset) ? `<span class="unassigned-inbox-origin is-unknown gw-type-body-sm" data-source-unknown="true" title="无可证明归属的资产，仅管理员可见">${escapeText(asset.origin_label || '来源未知')}</span>`
          : (asset.origin_label ? `<span class="unassigned-inbox-origin gw-type-body-sm" data-origin-label>${escapeText(asset.origin_label)}</span>` : '')}</div>
        <select data-move-project style="width:152px;" aria-label="目标项目" ${projects.length ? '' : 'disabled'}>${options || '<option value="">暂无可写项目</option>'}</select>
        <button type="button" class="hw-btn btn-size-sm unassigned-inbox-move" data-move-asset ${projects.length ? '' : 'disabled'}>移入项目</button>
      </li>`).join('') : '<li class="unassigned-inbox-empty">没有未归属资产</li>';
    list.querySelectorAll('[data-move-asset]').forEach(button => button.addEventListener('click', () => {
      const row = button.closest('[data-asset-id]');
      moveToProject(row.dataset.assetId, row.querySelector('[data-move-project]')?.value);
    }));
    const count = entry()?.querySelector('[data-unassigned-count]');
    if (count) count.textContent = String(snapshot.total);
  }

  function setInboxStatus(message, {isError = false, isLoading = false} = {}) {
    const status = document.getElementById('unassignedInboxStatus');
    if (status) {
      status.textContent = message;
      status.dataset.error = isError ? 'true' : 'false';
      status.dataset.loading = isLoading ? 'true' : 'false';
      status.setAttribute('aria-busy', isLoading ? 'true' : 'false');
    }
    const panel = document.querySelector('#unassignedInboxDialog .unassigned-inbox-panel');
    if (panel) panel.setAttribute('aria-busy', isLoading ? 'true' : 'false');
  }

  function ensureDialog() {
    let dialog = document.getElementById('unassignedInboxDialog');
    if (dialog) return dialog;
    dialog = document.createElement('div');
    dialog.id = 'unassignedInboxDialog';
    dialog.className = 'unassigned-inbox-scrim';
    dialog.setAttribute('data-floating-surface', 'unassigned-inbox-dialog');
    dialog.style.cssText = 'position:fixed;inset:0;z-index:80;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.6);';
    dialog.innerHTML = `<div data-floating-content class="unassigned-inbox-panel" role="dialog" aria-modal="true" aria-labelledby="unassignedInboxTitle">
      <div class="unassigned-inbox-head"><strong id="unassignedInboxTitle">未归属资产</strong>
        <button type="button" class="hw-btn btn-size-sm" data-floating-close data-close-inbox>关闭</button></div>
      <p class="unassigned-inbox-hint">这些资产尚未归属任何项目；系统不会自动归属，请手动选择项目移入。</p>
      <p id="unassignedInboxStatus" class="unassigned-inbox-status" role="status" aria-live="polite"></p>
      <ul class="unassigned-inbox-list" data-unassigned-list></ul></div>`;
    dialog.querySelector('[data-close-inbox]').addEventListener('click', closeInbox);
    dialog.addEventListener('click', event => { if (event.target === dialog) inboxGeneration += 1; });
    dialog.addEventListener('click', event => { if (event.target === dialog) close(); });
    document.body.appendChild(dialog);
    return dialog;
  }

  let inboxGeneration = 0;

  async function fetchSnapshot() {
    const data = await request(`${INBOX}?limit=500`);
    return {assets: Array.isArray(data.assets) ? data.assets : (data.items || []), revision: data.revision, total: Number(data.total) || 0};
  }

  async function fetchProjects() {
    const data = await request('/api/asset-registry/projects?archived=false');
    return (data.projects || []).filter(p => p && p.project_id && !p.archived_at && !p.deleted_at);
  }

  async function open() {
    const dialog = ensureDialog();
    const list = dialog.querySelector('[data-unassigned-list]');
    if (list) list.innerHTML = '';
    setInboxStatus('正在读取未归属资产…', {isLoading: true});
    const generation = ++inboxGeneration;
    const isCurrent = () => generation === inboxGeneration && document.getElementById('unassignedInboxDialog') === dialog;
    try {
      const [nextSnapshot, nextProjects] = await Promise.all([fetchSnapshot(), fetchProjects()]);
      if (!isCurrent()) return 'stale';
      snapshot = nextSnapshot;
      projects = nextProjects;
      render();
      setInboxStatus('');
      return 'open';
    } catch (error) {
      if (!isCurrent()) return 'stale';
      if (list) list.innerHTML = '';
      const message = `无法读取未归属资产：${error.message}`;
      notify(message, true);
      setInboxStatus(message, {isError: true});
      return 'error';
    }
  }

  function close() { document.getElementById('unassignedInboxDialog')?.remove(); }

  function closeInbox() {
    inboxGeneration += 1;
    close();
  }

  async function moveToProject(assetId, projectId) {
    if (busy) return 'busy';
    if (!projectId) { notify('请先选择目标项目', true); return 'no_project'; }
    busy = true;
    const versionOf = () => snapshot.assets.find(a => a.asset_id === assetId)?.asset_version;
    const post = assetVersion => request(`/api/assets/${encodeURIComponent(assetId)}/move-to-project`, {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({project_id: projectId, expected_asset_version: assetVersion})});
    try {
      try {
        await post(versionOf());
      } catch (error) {
        if (error.status !== 409) throw error;
        await load();
        render();
        if (error.code === 'ASSET_ALREADY_ASSIGNED' || !snapshot.assets.some(a => a.asset_id === assetId)) {
          notify('该资产已被归属到项目，列表已刷新', true);
          return 'already_assigned';
        }
        try { await post(versionOf()); }
        catch (retryError) {
          if (retryError.status === 409) { await load().catch(() => {}); render(); notify('移入失败：该资产刚被其他操作修改，请稍后重试', true); return 'conflict'; }
          throw retryError;
        }
      }
      await load();
      render();
      const project = projects.find(p => p.project_id === projectId);
      notify(`已移入项目「${project?.name || projectId}」`);
      return 'moved';
    } catch (error) {
      notify(`移入项目失败：${error.message}`, true);
      return 'error';
    } finally {
      busy = false;
    }
  }

  return {open, close: closeInbox, refreshEntry, moveToProject, sourceUnknown, load, get snapshot() { return snapshot; }};
})();

/** The Workbench shell delegates all asset operations to the canonical asset manager. */
window.WorkbenchAssets = (() => {
  'use strict';
  let frame = null;
  let status = null;
  let boundFrame = null;
  let frameLoadHandler = null;
  // 【QIN-566】外壳侧栏状态：数据由内嵌页推送（同源直调），外壳只负责渲染与选中联动。
  let categories = null;
  let createButton = null;
  let createButtonClickHandler = null;
  let sidebarSnapshot = '';
  // 【QIN-603 AC3】结构签名（不含选中态与计数）：用来区分「只换选中项 / 只变计数 / 真的换树」。
  let sidebarStructure = '';
  // 【QIN-659 AC2】挂载目录树隐藏空文件夹偏好与最近一次快照缓存。
  const HIDE_EMPTY_FOLDERS_KEY = 'gw.asset.tree.hideEmptyFolders';
  let lastTreeSnapshot = null;

  function isHideEmptyFoldersEnabled() {
    try {
      return window?.localStorage?.getItem?.(HIDE_EMPTY_FOLDERS_KEY) === '1';
    } catch (_) {
      return false;
    }
  }

  function filterEmptyTreeNodes(nodes, hideEmpty) {
    if (!Array.isArray(nodes)) return [];
    if (!hideEmpty) return nodes;
    const result = [];
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue;
      const filteredChildren = filterEmptyTreeNodes(node.children, true);
      const isLoading = Boolean(node.loading);
      const hasSelfCount = node.count !== '' && node.count !== undefined && node.count !== null && Number(node.count) > 0;
      const hasDescendantAssets = Boolean(node.hasNonEmptyDescendant);
      if (isLoading || hasSelfCount || hasDescendantAssets || filteredChildren.length > 0) {
        result.push({
          ...node,
          children: filteredChildren,
          hasChildren: node.expanded ? filteredChildren.length > 0 : Boolean(node.hasChildren),
        });
      }
    }
    return result;
  }

  function manager() {
    try { return frame.contentDocument; } catch (_) { return null; }
  }

  // 父页状态条必须明说「未接入」并带结构化标记（用户 2026-09-21 裁决第 3 项）。
  // QIN-612：文案统一经外壳中条入口发布（runner/配色/TTL/代际由入口负责），
  // 降级标记与 nextAction 仍写在本节点属性上，供契约测试与父页读取。
  function setVaultStatus(text, options = {}) {
    const projected = text && typeof text === 'object' ? text : null;
    const rawEmpty = text == null || text === '';
    const value = projected?.message || text || '准备就绪';
    const kind = projected?.kind || (/未纳入当前切片/.test(value) ? 'not_integrated'
      : (/暂时不可用/.test(value) ? 'service_unavailable' : ''));
    if (!status) return;
    status.title = value;
    if (kind) status.setAttribute('data-gw-degradation', kind);
    else status.removeAttribute('data-gw-degradation');
    if (status.dataset) {
      if (projected?.nextAction) status.dataset.nextAction = projected.nextAction;
      else delete status.dataset.nextAction;
    }
    const bus = window.GWTopbarStatus;
    const idleText = bus?.snapshot?.()?.idleText || '准备就绪';
    // 结构化任务状态优先映射 phase/tone，其余文本统一走 GWTopbarStatus.classify 识别进行中与危险态。
    const hintedPhase = options?.phase || (
      rawEmpty ? 'idle'
        : (projected?.status === 'queued' || projected?.status === 'running' || projected?.kind === 'pending') ? 'progress'
        : (projected ? 'done' : undefined)
    );
    const hintedTone = options?.tone || (
      hintedPhase === 'progress' ? 'info'
        : (kind === 'service_unavailable' || projected?.status === 'failed') ? 'danger'
        : undefined
    );
    const classified = typeof bus?.classify === 'function'
      ? bus.classify(value, {phase: hintedPhase, tone: hintedTone, idleText})
      : {
          phase: hintedPhase || (rawEmpty || value === idleText ? 'idle' : 'done'),
          tone: hintedTone || (kind === 'service_unavailable' || projected?.status === 'failed' ? 'danger' : 'info'),
        };
    let handled = false;
    if (classified.phase === 'idle' && typeof bus?.clear === 'function') {
      bus.clear();
      handled = Boolean(bus.snapshot?.());
    } else if (typeof bus?.announce === 'function') {
      handled = Boolean(bus.announce(value, {
        tone: classified.tone,
        phase: classified.phase === 'idle' ? 'done' : classified.phase,
      }));
    }
    if (!handled) {
      // 外壳入口尚未加载时的双层兜底：
      // 1) 真实/可挂载 DOM 仅写或保活 [data-gw-topbar-runner]，严禁直写 status.textContent 清空子节点；
      // 2) 无 querySelector / 无 appendChild 的最小非 DOM stub 保留 status.textContent 兼容（c10-t3）。
      const runner = status.querySelector?.('[data-gw-topbar-runner]');
      if (runner) {
        runner.textContent = value;
      } else if (typeof status.appendChild === 'function' && typeof document?.createElement === 'function') {
        const created = document.createElement('span');
        if (created && typeof created.setAttribute === 'function') {
          created.setAttribute('data-gw-topbar-runner', '');
          created.textContent = value;
          status.appendChild(created);
        } else {
          status.textContent = value;
        }
      } else {
        status.textContent = value;
      }
    }
  }

  // 把 iframe 内的显式降级同步到父页状态条，避免父页看起来「一切正常」。
  function mirrorFrameDegradation() {
    const doc = manager();
    if (!doc) return;
    const marked = doc.querySelector('[data-gw-degradation]');
    if (!marked) return;
    const kind = marked.getAttribute('data-gw-degradation') || 'not_integrated';
    const text = (marked.textContent || '').trim();
    const bus = window.GWTopbarStatus;
    let handled = false;
    if (!text && typeof bus?.clear === 'function') {
      bus.clear();
      handled = Boolean(bus.snapshot?.());
    } else if (text && typeof bus?.announce === 'function') {
      handled = Boolean(bus.announce(text, { phase: 'done', tone: 'warning' }));
    }
    if (!handled) {
      const runner = status.querySelector?.('[data-gw-topbar-runner]');
      if (runner) {
        runner.textContent = text;
      } else if (typeof status.appendChild === 'function' && typeof document?.createElement === 'function') {
        const created = document.createElement('span');
        if (created && typeof created.setAttribute === 'function') {
          created.setAttribute('data-gw-topbar-runner', '');
          created.textContent = text;
          status.appendChild(created);
        } else {
          status.textContent = text;
        }
      } else {
        status.textContent = text;
      }
    }
    status.title = text;
    status.setAttribute('data-gw-degradation', kind);
  }
  function waitForControl(selector) {
    const doc = manager();
    if (!doc) return Promise.reject(new Error('资产库暂不可访问，请刷新页面。'));
    const found = doc.querySelector(selector);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const watch = new MutationObserver(() => {
        const control = doc.querySelector(selector);
        if (control) { clearTimeout(timer); watch.disconnect(); resolve(control); }
      });
      const timer = setTimeout(() => {
        watch.disconnect();
        reject(new Error('资产库尚未就绪，请检查登录状态或刷新页面。'));
      }, 10000);
      watch.observe(doc.body, {childList: true, subtree: true});
    });
  }

  // 【QIN-566】外壳侧栏唯一导航：内嵌页推送树快照，外壳渲染并联动选中态（同源直调，无新增 API）。
  function updateSidebarSelection(id) {
    const selectedId = String(id || '');
    categories?.querySelectorAll('[data-asset-tree-entry]').forEach(button => {
      const active = button.dataset.assetTreeEntry === selectedId;
      button.classList.toggle('is-active', active);
      button.classList.toggle('active', active);
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
  }

  // 【QIN-579】整理能力桥接对象获取与侧栏交互支撑
  function organizeBridge() {
    try { return frame?.contentWindow?.GWAssetOrganizeBridge || null; } catch(_) { return null; }
  }

  let shellOrganizeDrag = null;
  let shellDropHint = null;

  function clearShellDropHint() {
    if (shellDropHint?.button) {
      shellDropHint.button.classList.remove('is-organize-drop-into', 'is-organize-drop-before', 'is-organize-drop-after');
    }
    shellDropHint = null;
  }

  function closeShellOrganizeMenu() {
    document.getElementById('assetOrganizeMenu')?.remove();
    const catEl = (typeof categories !== 'undefined' && categories) || document.getElementById('assetCategories');
    catEl?.querySelectorAll?.('.is-context-open').forEach(el => el.classList.remove('is-context-open'));
  }

  let shellOrganizeToastTimer = 0;
  function openShellSmartSearchSettings() {
    const targetUrl = '/static/pages/settings.html?section=smart-search';
    if (typeof window !== 'undefined' && window.location) {
      if (window.top && window.top !== window) {
        try { window.top.location.href = targetUrl; return; } catch (_) {}
      }
      window.location.href = targetUrl;
    }
  }
  function showShellOrganizeToast(text, undoable = false, action = null) {
    document.getElementById('assetOrganizeToast')?.remove();
    if (shellOrganizeToastTimer) {
      clearTimeout(shellOrganizeToastTimer);
      shellOrganizeToastTimer = 0;
    }
    const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[ch]));
    const toast = document.createElement('div');
    toast.id = 'assetOrganizeToast';
    toast.className = 'asset-organize-toast';
    toast.setAttribute('role', 'status');
    const hasAction = Boolean(action && action.label && typeof action.onClick === 'function');
    toast.innerHTML = `<i data-lucide="folder-cog"></i><span>${esc(text)}</span>${undoable ? '<button type="button" class="asset-organize-toast-undo" data-asset-organize-undo-now><i data-lucide="undo-2"></i><span>撤销</span></button>' : ''}${hasAction ? `<button type="button" class="asset-organize-toast-action" data-shell-organize-toast-action>${esc(action.label)}</button>` : ''}`;
    if (hasAction) {
      toast.querySelector('[data-shell-organize-toast-action]')?.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        action.onClick();
      });
    }
    document.body.appendChild(toast);
    window.lucide?.createIcons();
    const durationMs = hasAction ? 8000 : 4200;
    shellOrganizeToastTimer = setTimeout(() => {
      shellOrganizeToastTimer = 0;
      toast.remove();
    }, durationMs);
  }

  function openShellOrganizeMenu(target, clientX, clientY) {
    closeShellOrganizeMenu();
    const catEl = (typeof categories !== 'undefined' && categories) || document.getElementById('assetCategories');
    if (target?.key && catEl?.querySelector) {
      try {
        catEl.querySelector(`[data-asset-tree-entry="${CSS.escape(String(target.key))}"]`)?.classList.add('is-context-open');
      } catch (_) {}
    }
    const menu = document.createElement('div');
    menu.id = 'assetOrganizeMenu';
    menu.className = 'asset-organize-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', '文件夹整理');
    const title = document.createElement('div');
    title.className = 'asset-organize-menu-title';
    title.innerHTML = `<i data-lucide="folder-cog"></i><span>${target.name || '文件夹整理'}</span>`;
    menu.appendChild(title);

    const isRoot = Boolean(target.isRoot);
    const bridge = organizeBridge();
    const canOrganize = Boolean(bridge?.canOrganize?.(target.key));
    const canToggleAssetsVisibility = Boolean(bridge?.canToggleAssetsVisibility?.(target.key));
    const canManageResourceFolders = Boolean(bridge?.canManageResourceFolders?.());
    const canRunShotVectorJob = isRoot && Boolean(bridge?.canRunShotVectorJob?.(target.key));
    const canRunAsrJob = isRoot && Boolean(bridge?.canRunShotVectorJob?.(target.key));
    let shotVectorButton = null;
    let asrButton = null;
    let videoDescriptionButton = null;
    let contentLabelButton = null;
    let hideEmptyFolders = false;
    try {
      hideEmptyFolders = window?.localStorage?.getItem?.('gw.asset.tree.hideEmptyFolders') === '1';
    } catch (_) {}
    const isAncestorHidden = Boolean(target.inherited_hidden);
    const isEffectiveHidden = Boolean(target.assets_hidden || target.self_hidden || isAncestorHidden);
    const toggleAssetsDisabled = isAncestorHidden;
    const toggleAssetsTitle = isAncestorHidden ? '上级文件夹已隐藏，请先恢复上级显示' : '';
    const items = [
      { id: 'new', attr: 'data-asset-organize-new', label: '新建子文件夹', icon: 'folder-plus', disabled: isRoot && !canOrganize },
      { id: 'rename', attr: 'data-asset-organize-rename', label: '重命名', icon: 'pencil', disabled: isRoot },
      { id: 'open', attr: 'data-asset-organize-open', label: '在系统中打开', icon: 'folder-open', disabled: isRoot && !canOrganize },
      { id: 'delete', attr: 'data-asset-organize-delete', label: '删除（进回收站）', icon: 'trash-2', disabled: isRoot, danger: true },
      ...(canToggleAssetsVisibility ? [{
        id: 'toggle-assets',
        attr: 'data-asset-organize-toggle-assets',
        label: isEffectiveHidden ? '显示素材' : '隐藏素材',
        icon: isEffectiveHidden ? 'eye' : 'eye-off',
        disabled: toggleAssetsDisabled,
        title: toggleAssetsTitle,
      }] : []),
      ...(isRoot ? [
        { id: 'transcribe', attr: 'data-asset-organize-asr', label: '转写台词', icon: 'audio-lines', disabled: true },
        { id: 'shot-vectors', attr: 'data-asset-organize-shot-vectors', label: '补跑视觉向量（图片+镜头）', icon: 'scan-search', disabled: true },
        { id: 'content-labels', attr: 'data-asset-organize-content-labels', label: 'VLM 图片自动打标', icon: 'tags', disabled: !canRunShotVectorJob },
        { id: 'video-descriptions', attr: 'data-asset-organize-video-descriptions', label: '批量镜头描述与打标', icon: 'sparkles', disabled: true },
        {
          id: 'toggle-empty',
          attr: 'data-asset-organize-toggle-empty',
          label: hideEmptyFolders ? '显示空文件夹' : '隐藏空文件夹',
          icon: hideEmptyFolders ? 'eye' : 'eye-off',
          disabled: false,
        },
        { id: 'remove-root', attr: 'data-asset-organize-remove-root', label: '移出资源库', icon: 'folder-minus', disabled: !canManageResourceFolders },
        { id: 'purge-root', attr: 'data-asset-organize-purge-root', label: '清除索引', icon: 'trash-2', disabled: !canManageResourceFolders, danger: true },
      ] : []),
    ];

    items.forEach(item => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('role', 'menuitem');
      btn.setAttribute(item.attr, '');
      if (item.disabled) btn.disabled = true;
      if (item.title) btn.title = item.title;
      if (item.id === 'shot-vectors') shotVectorButton = btn;
      if (item.id === 'content-labels') contentLabelButton = btn;
      if (item.id === 'video-descriptions') videoDescriptionButton = btn;
      if (item.id === 'shot-vectors' && !canRunShotVectorJob) btn.title = '仅可对可管理的持久资源根补跑视觉向量';
      if (item.id === 'transcribe') {
        asrButton = btn;
        if (!canRunAsrJob) btn.title = '仅可对可管理的持久资源根转写台词';
      }
      if (item.danger) btn.className = 'is-danger';
      btn.innerHTML = `<i data-lucide="${item.icon}"></i><span>${item.label}</span>`;
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (item.id === 'transcribe') {
          if (btn.disabled || !canRunAsrJob) return;
          closeShellOrganizeMenu();
          showShellOrganizeToast('正在提交台词转写任务');
          try {
            const response = await fetch('/api/asset-registry/asr/jobs', {
              method:'POST', credentials:'same-origin',
              headers:{'Content-Type':'application/json', 'Idempotency-Key':`asr:${target.rootId}:${Date.now()}`},
              body:JSON.stringify({root_id:String(target.rootId || '')}),
            });
            const body = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(body?.detail?.message || '转写任务提交失败');
            const jobId = String(body?.job_id || '');
            if (!jobId) throw new Error('服务未返回转写任务编号');
            const deadline = Date.now() + 120000;
            while (Date.now() < deadline) {
              await new Promise(resolve => setTimeout(resolve, 500));
              const poll = await fetch(`/api/asset-registry/workspace-jobs/${encodeURIComponent(jobId)}`, {credentials:'same-origin', headers:{Accept:'application/json'}});
              const state = await poll.json().catch(() => ({}));
              if (!poll.ok) throw new Error(state?.detail?.message || '读取转写任务状态失败');
              const job = state?.job || state;
              if (job.status === 'succeeded') {
                const result = job.result || {};
                showShellOrganizeToast(`转写完成：${Number(result.transcribed || 0)} 个视频，${Number(result.indexed_segments || 0)} 个镜头台词${Number(result.skipped_no_audio || 0) ? `，${Number(result.skipped_no_audio)} 个无音轨跳过` : ''}`);
                return;
              }
              if (['failed','cancelled','interrupted'].includes(job.status)) {
                throw new Error(`台词转写${job.status === 'failed' ? '失败' : '已停止'}：${job.error_code || job.status}`);
              }
            }
            showShellOrganizeToast('转写任务仍在后台运行，可稍后查看任务状态');
          } catch (error) {
            showShellOrganizeToast(error?.message || '台词转写启动失败');
          }
          return;
        }
        if (item.id === 'shot-vectors') {
          if (btn.disabled || !canRunShotVectorJob) return;
          const currentBridge = organizeBridge();
          if (typeof currentBridge?.runShotVectorJob !== 'function') return;
          closeShellOrganizeMenu();
          showShellOrganizeToast('正在提交视觉向量补跑任务（图片+镜头）');
          try {
            const job = await currentBridge.runShotVectorJob(target.rootId, target.name);
            if (job?.status === 'succeeded') {
              const result = job.result || {};
              showShellOrganizeToast(`补跑完成：图片 ${Number(result.images || 0)} 张、镜头 ${Number(result.shots || 0)} 个、${Number(result.frames || 0)} 帧`);
            } else if (['failed', 'cancelled', 'interrupted'].includes(job?.status)) {
              showShellOrganizeToast('视觉向量补跑失败，请查看任务状态');
            } else {
              showShellOrganizeToast('补跑任务已提交，仍在后台运行');
            }
          } catch (_) {
            showShellOrganizeToast('视觉向量补跑启动失败');
          }
          return;
        }
        if (item.id === 'content-labels') {
          if (btn.disabled || !canRunShotVectorJob || !target.rootId) return;
          closeShellOrganizeMenu();
          if (btn.dataset.vlmConfigured === 'false') {
            showShellOrganizeToast(
              '尚未配置可用的 VLM 视觉模型，请前往「设置 → 智能检索与媒体分析」配置',
              false,
              { label: '前往设置', onClick: openShellSmartSearchSettings },
            );
            return;
          }
          const currentBridge = organizeBridge();
          if (typeof currentBridge?.runContentLabelJob !== 'function') {
            showShellOrganizeToast('素材库视图正在初始化，请稍后重试 VLM 图片自动打标');
            return;
          }
          showShellOrganizeToast('正在提交 VLM 图片自动打标任务');
          try {
            const outcome = await currentBridge.runContentLabelJob(target.rootId, target.name, {
              onProgress: (payload) => {
                const progressMsg = typeof payload === 'string' ? payload : String(payload?.message || '');
                if (progressMsg && (!payload || payload.status === 'submitting' || payload.status === 'running')) {
                  showShellOrganizeToast(progressMsg);
                }
              },
            });
            if (outcome?.status === 'unconfigured') {
              showShellOrganizeToast(
                outcome.message || '尚未配置可用的 VLM 视觉模型，请前往设置配置',
                false,
                { label: '前往设置', onClick: openShellSmartSearchSettings },
              );
            } else if (outcome?.status === 'succeeded') {
              showShellOrganizeToast(outcome.message || 'VLM 图片自动打标已完成');
            } else if (outcome?.message) {
              showShellOrganizeToast(outcome.message);
            } else {
              showShellOrganizeToast('VLM 图片自动打标任务已结束');
            }
          } catch (error) {
            const msg = error?.message || 'VLM 图片自动打标任务提交失败';
            const errCode = String(error?.code || error?.detail?.code || '').trim().toUpperCase();
            if (errCode === 'VLM_MODEL_UNAVAILABLE' || errCode === 'VLM_PROVIDER_UNAVAILABLE') {
              showShellOrganizeToast(msg, false, { label: '前往设置', onClick: openShellSmartSearchSettings });
            } else {
              showShellOrganizeToast(msg);
            }
          }
          return;
        }
        if (item.id === 'video-descriptions') {
          if (btn.disabled || !canRunShotVectorJob || !target.rootId) return;
          closeShellOrganizeMenu();
          showShellOrganizeToast('正在提交镜头描述与打标任务');
          try {
            const requestId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
            const response = await fetch('/api/asset-registry/video-descriptions/jobs', {
              method:'POST', credentials:'same-origin',
              headers:{'Content-Type':'application/json', Accept:'application/json', 'Idempotency-Key':`video-descriptions:${target.rootId}:${requestId}`},
              body:JSON.stringify({root_id:target.rootId}),
            });
            const body = await response.json();
            if (!response.ok) throw new Error(body?.detail?.message || '任务提交失败');
            showShellOrganizeToast(`已提交镜头描述任务：${body?.job_id || '可在任务中心查看'}`);
          } catch (error) {
            showShellOrganizeToast(error?.message || '镜头描述任务提交失败');
          }
          return;
        }
        closeShellOrganizeMenu();
        const bridge = organizeBridge();
        if (item.id === 'toggle-empty') {
          const nextHide = !hideEmptyFolders;
          try {
            window?.localStorage?.setItem?.('gw.asset.tree.hideEmptyFolders', nextHide ? '1' : '0');
          } catch (_) {}
          try {
            if (typeof CustomEvent === 'function') {
              window?.dispatchEvent?.(new CustomEvent('gw:asset-tree-toggle-empty', { detail: { hideEmpty: nextHide } }));
            }
          } catch (_) {}
          bridge?.setHideEmptyFolders?.(nextHide);
          return;
        }
        if (item.id === 'toggle-assets') {
          await bridge?.setMountedRootAssetsHidden?.(target, !Boolean(target.assets_hidden));
          return;
        }
        if (!bridge) return;
        if (item.id === 'new') openShellCreateDialog(target.key);
        else if (item.id === 'rename') beginShellRename(target.key);
        else if (item.id === 'open') {
          const res = await bridge.openInSystem(target.key);
          if (res?.status === 'opened') showShellOrganizeToast('已在系统中打开文件夹');
          else showShellOrganizeToast(res?.message || '无法在系统中打开该文件夹');
        } else if (item.id === 'delete') {
          openShellDeleteDialog(target.key, target.name);
        } else if (item.id === 'remove-root') {
          await bridge.executeResourceFolderAction(target, 'remove');
        } else if (item.id === 'purge-root') {
          await bridge.executeResourceFolderAction(target, 'purge');
        }
      });
      menu.appendChild(btn);
    });
    if (asrButton && typeof fetch === 'function') {
      fetch('/api/asset-registry/asr/status', {credentials:'same-origin', headers:{Accept:'application/json'}})
        .then(async response => {
          const body = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(body?.detail?.message || '读取 ASR 状态失败');
          if (!asrButton.isConnected) return;
          const ready = body?.enabled === true && body?.ready === true;
          asrButton.disabled = !ready || !canRunAsrJob;
          asrButton.title = ready
            ? '异步转写此资源根内可见视频的台词'
            : (body?.message || (!body?.enabled ? '请先在设置中启用语音台词转写' : '本机 ASR 模型尚未就绪'));
        })
        .catch(error => {
          if (asrButton.isConnected) asrButton.title = error?.message || '无法读取本机 ASR 状态';
        });
    }

    if (shotVectorButton && canRunShotVectorJob && typeof bridge?.getShotVectorStatus === 'function') {
      bridge.getShotVectorStatus().then(status => {
        if (!shotVectorButton.isConnected) return;
        const ready = status?.enabled === true && status?.ready === true;
        shotVectorButton.disabled = !ready;
        shotVectorButton.title = ready
          ? '在此资源根内异步补跑可见图片与视频镜头的视觉向量'
          : (status?.message || (status?.enabled === false ? '请先在设置中启用视觉语义检索' : '本地视觉模型或索引尚未就绪'));
      }).catch(() => {
        if (shotVectorButton.isConnected) shotVectorButton.title = '无法读取本地视觉模型状态';
      });
    }
    if ((videoDescriptionButton || contentLabelButton) && canRunShotVectorJob && typeof fetch === 'function') {
      fetch('/api/asset-registry/video-descriptions/settings', {credentials:'same-origin', headers:{Accept:'application/json'}})
        .then(response => response.json().then(body => ({response, body})))
        .then(({response, body}) => {
          const configured = response.ok && body?.configured === true;
          const fallbackTip = body?.detail?.message || '请先在智能检索与媒体分析中选择可用的视觉模型';
          if (videoDescriptionButton && videoDescriptionButton.isConnected) {
            videoDescriptionButton.disabled = !configured;
            videoDescriptionButton.title = configured
              ? '对该资源根内当前可见的视频镜头批量生成摘要与标签'
              : fallbackTip;
          }
          if (contentLabelButton && contentLabelButton.isConnected) {
            contentLabelButton.disabled = false;
            contentLabelButton.dataset.vlmConfigured = configured ? 'true' : 'false';
            contentLabelButton.title = configured
              ? '使用已配置的 VLM 视觉模型为该资源根内的图片/视频批量生成中文内容标签'
              : fallbackTip;
          }
        })
        .catch(() => {
          if (videoDescriptionButton && videoDescriptionButton.isConnected) videoDescriptionButton.title = '无法读取 VLM 设置';
          if (contentLabelButton && contentLabelButton.isConnected) contentLabelButton.title = '无法读取 VLM 设置';
        });
    } else {
      if (videoDescriptionButton) {
        videoDescriptionButton.title = canRunShotVectorJob
          ? '无法读取 VLM 设置'
          : '仅可对可管理的持久资源根批量补跑';
      }
      if (contentLabelButton) {
        contentLabelButton.title = canRunShotVectorJob
          ? '无法读取 VLM 设置'
          : '仅可对可管理的持久资源根运行 VLM 自动打标';
      }
    }

    menu.style.left = `${Math.max(8, Math.min(clientX, window.innerWidth - 230))}px`;
    menu.style.top = `${Math.max(8, Math.min(clientY, window.innerHeight - 240))}px`;
    document.body.appendChild(menu);
    window.lucide?.createIcons();
  }

  let activeShellDialogGen = 0;

  function openShellCreateDialog(parentKey) {
    activeShellDialogGen += 1;
    const dialogGen = activeShellDialogGen;
    document.querySelectorAll('#assetOrganizeDialogOverlay, .asset-organize-dialog-overlay').forEach(el => el.remove());
    const overlay = document.createElement('div');
    overlay.id = 'assetOrganizeDialogOverlay';
    overlay.className = 'asset-organize-dialog-overlay';
    overlay.innerHTML = `
      <div class="asset-organize-dialog" id="assetOrganizeDialog" data-floating-content role="dialog" aria-modal="true" aria-label="新建子文件夹">
        <header>
          <strong>新建子文件夹</strong>
          <button type="button" class="asset-organize-dialog-close" data-asset-organize-dialog-cancel aria-label="关闭">
            <i data-lucide="x"></i>
          </button>
        </header>
        <input class="asset-organize-dialog-input" data-asset-organize-dialog-input placeholder="文件夹名称" maxlength="120" aria-label="新文件夹名称">
        <p class="asset-organize-dialog-error" data-asset-organize-dialog-error style="color:#ef4444;font-size:var(--gw-type-body-sm);padding:4px 14px 0;margin:0;min-height:20px;"></p>
        <footer>
          <button class="hw-btn" type="button" data-asset-organize-dialog-cancel>取消</button>
          <button class="hw-btn hw-btn-gold" type="button" data-asset-organize-dialog-confirm>创建</button>
        </footer>
      </div>
    `;
    document.body.appendChild(overlay);
    window.lucide?.createIcons();

    const input = overlay.querySelector('input');
    const errorEl = overlay.querySelector('[data-asset-organize-dialog-error]');
    const confirmBtn = overlay.querySelector('[data-asset-organize-dialog-confirm]');
    input?.focus();

    let isSubmitting = false;
    const closeDialog = () => {
      activeShellDialogGen += 1;
      overlay.remove();
    };
    window.FloatingDismissal?.mark?.(overlay, {
      kind: 'modal',
      content: '[data-floating-content], [role="dialog"]',
      close: closeDialog,
      removeOnClose: true,
    });
    const confirm = async () => {
      if (isSubmitting) return;
      const name = String(input?.value || '').trim();
      if (!name) {
        if (errorEl) errorEl.textContent = '请输入文件夹名称';
        input?.focus();
        return;
      }
      isSubmitting = true;
      const submitGen = dialogGen;
      if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.textContent = '创建中...';
      }
      if (errorEl) errorEl.textContent = '';
      try {
        const bridge = organizeBridge();
        if (!bridge?.createFolder) throw new Error('资产库尚未就绪，请稍后重试');
        await bridge.createFolder(parentKey, name, {
          isCancelled: () => submitGen !== activeShellDialogGen || !overlay.isConnected,
        });
        if (submitGen !== activeShellDialogGen || !overlay.isConnected) return;
        closeDialog();
        showShellOrganizeToast(`已新建文件夹「${name}」`, true);
      } catch (err) {
        if (submitGen !== activeShellDialogGen || !overlay.isConnected) return;
        if (errorEl) errorEl.textContent = err.message || '创建文件夹失败';
        isSubmitting = false;
        if (confirmBtn) {
          confirmBtn.disabled = false;
          confirmBtn.textContent = '创建';
        }
      }
    };

    overlay.addEventListener('click', (e) => {
      const cancelEl = e.target.closest('[data-asset-organize-dialog-cancel]');
      if (cancelEl || e.target === overlay) {
        e.preventDefault();
        e.stopPropagation();
        closeDialog();
        return;
      }
      const confirmEl = e.target.closest('[data-asset-organize-dialog-confirm]');
      if (confirmEl) {
        e.preventDefault();
        e.stopPropagation();
        void confirm();
        return;
      }
    });

    const handleKeydown = (e) => {
      if (e.key === 'Enter' && e.target === input) {
        e.preventDefault();
        e.stopPropagation();
        void confirm();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeDialog();
      }
    };
    overlay.addEventListener('keydown', handleKeydown);
  }

  function openShellDeleteDialog(key, name) {
    activeShellDialogGen += 1;
    const dialogGen = activeShellDialogGen;
    document.querySelectorAll('#assetOrganizeDialogOverlay, .asset-organize-dialog-overlay').forEach(el => el.remove());
    const overlay = document.createElement('div');
    overlay.id = 'assetOrganizeDialogOverlay';
    overlay.className = 'asset-organize-dialog-overlay';
    overlay.innerHTML = `
      <div class="asset-organize-dialog" id="assetOrganizeDialog" data-floating-content role="dialog" aria-modal="true" aria-label="删除文件夹">
        <header>
          <strong>删除文件夹</strong>
          <button type="button" class="asset-organize-dialog-close" data-asset-organize-dialog-cancel aria-label="关闭">
            <i data-lucide="x"></i>
          </button>
        </header>
        <p class="asset-organize-dialog-hint">将文件夹「${name || '文件夹'}」移入应用回收站？（源文件与历史索引均保留，可用 Ctrl+Z 撤销）</p>
        <p class="asset-organize-dialog-error" data-asset-organize-dialog-error style="color:#ef4444;font-size:var(--gw-type-body-sm);padding:4px 14px 0;margin:0;min-height:20px;"></p>
        <footer>
          <button class="hw-btn" type="button" data-asset-organize-dialog-cancel>取消</button>
          <button class="hw-btn hw-btn-danger" type="button" data-asset-organize-dialog-confirm>删除</button>
        </footer>
      </div>
    `;
    document.body.appendChild(overlay);
    window.lucide?.createIcons();

    const errorEl = overlay.querySelector('[data-asset-organize-dialog-error]');
    const confirmBtn = overlay.querySelector('[data-asset-organize-dialog-confirm]');

    let isSubmitting = false;
    const closeDialog = () => {
      activeShellDialogGen += 1;
      overlay.remove();
    };
    window.FloatingDismissal?.mark?.(overlay, {
      kind: 'modal',
      content: '[data-floating-content], [role="dialog"]',
      close: closeDialog,
      removeOnClose: true,
    });
    confirmBtn?.focus?.({ preventScroll: true });

    const confirm = async () => {
      if (isSubmitting) return;
      isSubmitting = true;
      const submitGen = dialogGen;
      if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.textContent = '删除中...';
      }
      if (errorEl) errorEl.textContent = '';
      try {
        const bridge = organizeBridge();
        if (!bridge?.deleteFolder) throw new Error('资产库尚未就绪，请稍后重试');
        await bridge.deleteFolder(key);
        if (submitGen !== activeShellDialogGen || !overlay.isConnected) return;
        closeDialog();
        showShellOrganizeToast(`已移入回收站：${name}`, true);
      } catch (err) {
        if (submitGen !== activeShellDialogGen || !overlay.isConnected) return;
        if (errorEl) errorEl.textContent = err.message || '删除文件夹失败';
        isSubmitting = false;
        if (confirmBtn) {
          confirmBtn.disabled = false;
          confirmBtn.textContent = '删除';
        }
      }
    };

    overlay.addEventListener('click', (e) => {
      const cancelEl = e.target.closest('[data-asset-organize-dialog-cancel]');
      if (cancelEl || e.target === overlay) {
        e.preventDefault();
        e.stopPropagation();
        closeDialog();
        return;
      }
      const confirmEl = e.target.closest('[data-asset-organize-dialog-confirm]');
      if (confirmEl) {
        e.preventDefault();
        e.stopPropagation();
        void confirm();
        return;
      }
    });

    overlay.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeDialog();
      } else if (e.key === 'Enter' && !e.target?.closest?.('[data-asset-organize-dialog-cancel]')) {
        e.preventDefault();
        e.stopPropagation();
        void confirm();
      }
    });
  }

  function beginShellRename(key) {
    const button = categories.querySelector(`[data-asset-tree-entry="${CSS.escape(key)}"]`);
    if (!button) return;
    const labelSpan = button.querySelector('.asset-shell-nav-label');
    if (!labelSpan || button.querySelector('input')) return;
    const oldName = labelSpan.textContent;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'asset-organize-rename-input';
    input.value = oldName;
    input.setAttribute('data-asset-organize-rename-input', key);
    labelSpan.style.display = 'none';
    labelSpan.after(input);
    input.focus();
    input.select();

    let committed = false;
    const commit = async (save) => {
      if (committed) return;
      committed = true;
      const newName = input.value.trim();
      input.remove();
      labelSpan.style.display = '';
      if (save && newName && newName !== oldName) {
        labelSpan.textContent = newName;
        await organizeBridge()?.commitRename(key, newName);
      }
    };

    input.onkeydown = (e) => {
      if (e.key === 'Enter') { e.stopPropagation(); commit(true); }
      else if (e.key === 'Escape') { e.stopPropagation(); commit(false); }
    };
    input.onblur = () => commit(true);
  }

  function bindShellDragEvents(button, row) {
    if (row.draggable) {
      button.ondragstart = (e) => {
        shellOrganizeDrag = { key: row.key };
        e.dataTransfer?.setData('application/x-gw-organize', row.key);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
        button.classList.add('is-organize-dragging');
      };
      button.ondragend = () => {
        shellOrganizeDrag = null;
        clearShellDropHint();
        button.classList.remove('is-organize-dragging');
      };
    }

    button.ondragover = (e) => {
      const bridge = organizeBridge();
      const canOrganize = bridge?.canOrganize(row.key);
      if (!canOrganize) return;
      const isFolderDrag = Boolean(shellOrganizeDrag?.key);
      const isAssetDrag = Boolean(window.GWAssetDragState?.assetIds?.length);
      if (!isFolderDrag && !isAssetDrag) return;
      if (isFolderDrag && shellOrganizeDrag.key === row.key) return;

      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      const rect = button.getBoundingClientRect();
      const relY = (e.clientY - rect.top) / rect.height;
      const isRoot = Boolean(row.isRoot || (row.key.startsWith('mine:root:') && !row.key.includes('::')));
      let zone = 'into';
      if (!isRoot && isFolderDrag) {
        if (relY < 0.25) zone = 'before';
        else if (relY > 0.75) zone = 'after';
      }
      if (shellDropHint?.button !== button || shellDropHint?.zone !== zone) {
        clearShellDropHint();
        shellDropHint = { button, zone };
        if (zone === 'into') button.classList.add('is-organize-drop-into');
        else if (zone === 'before') button.classList.add('is-organize-drop-before');
        else button.classList.add('is-organize-drop-after');
      }
    };

    button.ondragleave = () => {
      if (shellDropHint?.button === button) clearShellDropHint();
    };

    button.ondrop = async (e) => {
      const bridge = organizeBridge();
      if (!bridge?.canOrganize(row.key)) return;
      e.preventDefault();
      const zone = shellDropHint?.zone || 'into';
      clearShellDropHint();

      if (shellOrganizeDrag?.key) {
        const dragKey = shellOrganizeDrag.key;
        shellOrganizeDrag = null;
        await bridge.moveFolder(dragKey, row.key, zone);
      } else if (window.GWAssetDragState?.assetIds?.length) {
        const assetIds = window.GWAssetDragState.assetIds;
        window.GWAssetDragState = null;
        await bridge.moveAssets(assetIds, row.key);
      }
    };
  }

  // 侧栏卡片渲染：支持折叠箭头、子目录树、拖拽与右键整理
  function shellNavButton(row, isSub = false, parentHidden = false) {
    const effectiveInherited = Boolean(row.inherited_hidden || parentHidden);
    const effectiveAssetsHidden = Boolean(row.assets_hidden || row.self_hidden || effectiveInherited);
    const effectiveRow = (effectiveInherited !== Boolean(row.inherited_hidden) || effectiveAssetsHidden !== Boolean(row.assets_hidden))
      ? { ...row, inherited_hidden: effectiveInherited, assets_hidden: effectiveAssetsHidden }
      : row;
    row = effectiveRow;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `asset-shell-nav-button tree-node-card${row.active ? ' is-active active' : ''}${isSub ? ' asset-shell-nav-button-sub' : ''}${row.assets_hidden ? ' is-assets-hidden' : ''}`;
    button.dataset.assetsHidden = row.assets_hidden ? 'true' : 'false';
    button.dataset.selfHidden = row.self_hidden ? 'true' : 'false';
    button.dataset.inheritedHidden = row.inherited_hidden ? 'true' : 'false';
    if (row.active) button.setAttribute('aria-current', 'page');
    button.title = row.name;
    button.dataset.assetTreeEntry = row.key;
    if (row.draggable) {
      button.setAttribute('draggable', 'true');
      button.setAttribute('data-asset-tree-drag', row.key);
    }

    const pin = document.createElement('div');
    pin.className = 'card-connector-pin';
    pin.setAttribute('aria-hidden', 'true');

    button.append(pin);

    // 展开/折叠标记（QIN-681）：卡片内不再留箭头列（约 26px 让给名称），
    // 有子文件夹行改为在卡片左侧外部同一标记槽画可点的 chevron（收起 >、展开 v），
    // 无子文件夹行仍只有那条 6×1.5px 金色短线，两类标记互斥、不再同时出现。
    // 点箭头只切换展开，点行内其它位置仍只选中。
    if (row.hasChildren) {
      button.classList.add('has-tree-toggle');
      const twisty = document.createElement('span');
      twisty.className = 'asset-shell-twisty';
      twisty.setAttribute('data-asset-tree-toggle', row.key);
      // 这是展开的唯一入口，不得对辅助技术隐藏：给可聚焦语义与展开态，
      // 键盘 Enter / Space 与鼠标点击等价（都只切换展开，不选中）。
      twisty.setAttribute('role', 'button');
      twisty.setAttribute('tabindex', '0');
      twisty.setAttribute('aria-label', `${row.expanded ? '折叠' : '展开'}${row.name || '文件夹'}`);
      twisty.setAttribute('aria-expanded', row.expanded ? 'true' : 'false');
      twisty.title = row.expanded ? '折叠' : '展开';
      twisty.innerHTML = `<i data-lucide="${row.expanded ? 'chevron-down' : 'chevron-right'}"></i>`;
      const toggleRow = (e) => {
        e.stopPropagation();
        organizeBridge()?.toggleExpand(row.key);
      };
      twisty.addEventListener('click', toggleRow);
      twisty.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
        e.preventDefault();
        toggleRow(e);
      });
      button.append(twisty);
    }

    const icon = document.createElement('i');
    icon.setAttribute('data-lucide', row.icon || 'folder');

    const label = document.createElement('span');
    label.className = 'asset-shell-nav-label';
    label.textContent = row.name;

    button.append(icon, label);

    if (row.badge > 0) {
      const badge = document.createElement('span');
      badge.className = 'asset-shell-nav-badge';
      badge.textContent = row.badge > 99 ? '99+' : row.badge;
      button.append(badge);
    } else if (row.loading) {
      const count = document.createElement('span');
      count.className = 'asset-shell-nav-count is-loading';
      count.textContent = '…';
      button.append(count);
    } else if (row.count !== '' && row.count !== undefined && row.count !== null && Number(row.count) >= 0) {
      const count = document.createElement('span');
      count.className = 'asset-shell-nav-count';
      count.textContent = Number(row.count).toLocaleString('zh-CN');
      button.append(count);
    }

    if (row.offline) {
      const offline = document.createElement('span');
      offline.className = 'asset-shell-nav-offline';
      offline.textContent = '离线';
      const countEl = button.querySelector('.asset-shell-nav-count, .asset-shell-nav-badge');
      if (countEl) button.insertBefore(offline, countEl);
      else button.append(offline);
    }

    button.addEventListener('click', () => activateTreeEntry(row.key));

    // 双击内联改名
    button.addEventListener('click', (e) => {
      if (Number(e.detail) >= 2 && !row.isRoot && organizeBridge()?.canOrganize(row.key)) {
        e.stopPropagation();
        beginShellRename(row.key);
      }
    });

    // 右键整理菜单：左栏树区域统一屏蔽浏览器原生菜单，仅可整理节点唤起黑金自定义菜单
    button.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (organizeBridge()?.canOrganize(row.key)) {
        openShellOrganizeMenu(row, e.clientX, e.clientY);
      } else if (organizeBridge()?.canToggleAssetsVisibility?.(row.key)) {
        openShellOrganizeMenu(row, e.clientX, e.clientY);
      }
    });

    // 拖拽移动交互
    bindShellDragEvents(button, row);

    // 展开子目录递归输出
    if (row.expanded && Array.isArray(row.children) && row.children.length > 0) {
      const wrapper = document.createElement('div');
      wrapper.className = 'asset-shell-nav-node-wrapper';
      wrapper.append(button);
      const sublist = document.createElement('div');
      sublist.className = 'asset-shell-nav-subtree';
      sublist.setAttribute('role', 'group');
      row.children.forEach(child => {
        sublist.append(shellNavButton(child, true, Boolean(row.assets_hidden)));
      });
      wrapper.append(sublist);
      return wrapper;
    }

    return button;
  }

  // 「资产总览」标题卡高亮随选中入口同步（registry = 总览态）。
  function syncOverviewSelection(selected) {
    const overview = document.getElementById('assetSidebarOverview');
    const registryActive = selected === 'registry';
    overview?.classList.toggle('is-active', registryActive);
    overview?.classList.toggle('active', registryActive);
    overview?.setAttribute('aria-pressed', String(registryActive));
    if (registryActive) overview?.setAttribute('aria-current', 'page');
    else overview?.removeAttribute('aria-current');
    overview?.closest('.asset-shell-overview-card')?.classList.toggle('is-active', registryActive);
    overview?.closest('.asset-shell-overview-card')?.classList.toggle('active', registryActive);
  }

  // 【QIN-603 AC3 / QIN-790】结构没变、只有计数/徽标变了：递归就地改父根与展开子目录文本节点。
  // 返回 false 表示某一行与现有 DOM 不匹配（例如新增/删减子目录节点），交回整树重建，不硬改。
  function patchSidebarCounts(rows) {
    for (const row of rows) {
      const button = categories.querySelector(`[data-asset-tree-entry="${CSS.escape(String(row.key || ''))}"]`);
      if (!button) return false;
      const badgeEl = button.querySelector('.asset-shell-nav-badge');
      const countEl = button.querySelector('.asset-shell-nav-count');
      const wantBadge = Number(row.badge) > 0 ? (Number(row.badge) > 99 ? '99+' : String(Number(row.badge))) : '';
      if (wantBadge) {
        if (!badgeEl || countEl) return false;
        if (badgeEl.textContent !== wantBadge) badgeEl.textContent = wantBadge;
      } else {
        const hasCount = row.count !== '' && row.count !== undefined && row.count !== null && Number(row.count) >= 0;
        if (hasCount) {
          if (badgeEl || !countEl) return false;
          const want = Number(row.count).toLocaleString('zh-CN');
          if (countEl.textContent !== want) countEl.textContent = want;
        } else if (badgeEl || countEl) {
          return false;
        }
      }
      if (Array.isArray(row.children) && row.children.length) {
        if (!patchSidebarCounts(row.children)) return false;
      }
    }
    return true;
  }

  function sumDirectChildCounts(children) {
    if (!Array.isArray(children) || !children.length) return 0;
    return children.reduce((total, child) => {
      const own = Number(child?.count);
      if (Number.isFinite(own) && own > 0) return total + own;
      return total + sumDirectChildCounts(child?.children);
    }, 0);
  }

  // 应用内嵌页推送的树快照：渲染收集箱 + 挂载资源（统一资源库总文件夹与物理子目录树）。
  function applyTreeSnapshot(snapshot) {
    if (!categories || !snapshot || typeof snapshot !== 'object') return;
    lastTreeSnapshot = snapshot;
    const hideEmpty = isHideEmptyFoldersEnabled();
    const selected = String(snapshot.selected_key || '');
    const badge = Math.max(0, Number(snapshot.inbox_badge || 0));
    const rawRoots = Array.isArray(snapshot.roots) ? snapshot.roots : [];
    const roots = rawRoots.filter(root => {
      const id = String(root?.id || '').toLowerCase();
      const name = String(root?.name || '').trim();
      return id !== 'video' && id !== 'image' && name !== '视频库素材' && name !== '图片库素材';
    });
    const seenRootPaths = new Map();
    const dedupedRoots = [];
    roots.forEach(root => {
      const path = String(root?.path || '').replace(/\\/g, '/').toLowerCase().trim();
      if(path){
        if(seenRootPaths.has(path)){
          const existing = dedupedRoots[seenRootPaths.get(path)];
          const count = Number(root?.count || 0);
          const existingCount = Number(existing?.count || 0);
          if(!existingCount && count > 0){
            existing.count = count;
          }
          if(root.name && (!existing.name || existing.name.endsWith('素材') || existing.name.startsWith('local_extra_'))){
            existing.name = root.name;
          }
          return;
        }
        seenRootPaths.set(path, dedupedRoots.length);
      }
      dedupedRoots.push(root);
    });
    const knownRootIds = new Set(dedupedRoots.map(r => String(r.id || '')));
    const displayRoots = dedupedRoots.map(root => {
      const filteredChildren = filterEmptyTreeNodes(root.children, hideEmpty);
      const hasChildren = root.expanded
        ? filteredChildren.length > 0
        : Boolean(root.hasChildren);
      // QIN-790：防止父根计数滞后为 0 而其下已展开子目录之和 > 0 出现倒挂
      const rawCount = root.count;
      const childSum = sumDirectChildCounts(root.children);
      let resolvedCount = rawCount;
      if (childSum > 0 && (rawCount === '' || rawCount === null || rawCount === undefined || Number(rawCount) < childSum)) {
        resolvedCount = childSum;
      }
      return {
        ...root,
        count: resolvedCount,
        children: filteredChildren,
        hasChildren,
      };
    });
    const rawBoards = Array.isArray(snapshot.boards) ? snapshot.boards : [];
    const independentBoards = rawBoards.filter(board => {
      const boardRootId = String(board?.rootId || board?.sources?.[0]?.id || '');
      return !knownRootIds.has(boardRootId);
    });

    const rows = [
      {key:'mine:inbox', name:'收集箱', icon:'inbox', badge, count:'', hasChildren:false},
      ...displayRoots.map(root => ({...root, key:`mine:root:${root.id}`, name:String(root.name || '未命名来源'), icon:root.icon || 'hard-drive', count:root.count, isRoot:true})),
      ...independentBoards.map(board => ({key:`mine:board:${board.id}`, name:String(board.name || '未命名资源库'), icon:String(board.icon || 'library'), count:'', hasChildren:false})),
    ];
    // 【QIN-603 AC3】selected 不再掺进快照字符串：只改选中项时结构完全没变，
    // 不该整树 replaceChildren + 全文档重扫图标。选中态由 updateSidebarSelection 就地改 class。
    const rowShape = row => ({
      key: row.key,
      name: row.name,
      icon: row.icon || '',
      offline: Boolean(row.offline),
      loading: Boolean(row.loading),
      assets_hidden: Boolean(row.assets_hidden),
      self_hidden: Boolean(row.self_hidden),
      inherited_hidden: Boolean(row.inherited_hidden),
      hasChildren: Boolean(row.hasChildren),
      childKeys: (Array.isArray(row.children) ? row.children : []).map(child => child?.key || ''),
    });
    const structureKey = JSON.stringify({ hideEmpty, rows: rows.map(rowShape) });
    const serialized = JSON.stringify({ hideEmpty, rows });
    updateSidebarSelection(selected);
    syncOverviewSelection(selected);
    if (serialized === sidebarSnapshot) return;
    // 结构没变、只有计数/徽标变了：就地改文本，不重建 DOM（选中态与焦点都不动）
    if (structureKey === sidebarStructure && patchSidebarCounts(rows)) {
      sidebarSnapshot = serialized;
      return;
    }
    sidebarStructure = structureKey;
    sidebarSnapshot = serialized;
    const focused = categories.contains(document.activeElement)
      ? document.activeElement.dataset.assetTreeEntry || null
      : null;
    const fragment = document.createDocumentFragment();

    // 主容器：保持「用户资源」属性兼容
    const mainGroup = document.createElement('div');
    mainGroup.className = 'asset-shell-nav-group';
    mainGroup.setAttribute('role', 'group');
    mainGroup.setAttribute('aria-label', '用户资源');

    const mainHeading = document.createElement('h3');
    mainHeading.className = 'asset-shell-nav-group-heading';
    mainHeading.textContent = '用户资源';
    const mainItems = document.createElement('div');
    mainItems.className = 'asset-shell-nav-group-items';

    // 1. 收集箱固定置顶
    mainItems.append(shellNavButton({
      key: 'mine:inbox',
      name: '收集箱',
      icon: 'inbox',
      badge,
      count: '',
      active: selected === 'mine:inbox',
      hasChildren: false,
    }));

    // 2. 挂载资源（统一资源库树，去掉「资源入口」「挂载文件夹」分段与子文件夹重复）
    const mountSection = document.createElement('div');
    mountSection.className = 'asset-shell-mount-section mt-2';
    const mountLabel = document.createElement('div');
    mountLabel.className = 'asset-tree-group-label';
    mountLabel.innerHTML = `<span>挂载资源</span><button class="asset-tree-group-add" type="button" data-asset-organize-group-new aria-label="新建文件夹" title="新建文件夹"><i data-lucide="plus"></i></button>`;
    mountLabel.querySelector('[data-asset-organize-group-new]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      openShellCreateDialog('');
    });
    mountSection.append(mountLabel);

    if (!displayRoots.length && !independentBoards.length) {
      const empty = document.createElement('span');
      empty.className = 'asset-shell-nav-empty';
      empty.textContent = '尚未挂载文件夹';
      mountSection.append(empty);
    } else {
      displayRoots.forEach(root => {
        mountSection.append(shellNavButton({
          ...root,
          key: `mine:root:${root.id}`,
          name: String(root.name || '未命名来源'),
          icon: root.icon || 'hard-drive',
          count: root.count,
          loading: Boolean(root.loading),
          offline: Boolean(root.offline),
          isRoot: true,
          active: selected === `mine:root:${root.id}`,
        }));
      });
      independentBoards.forEach(board => {
        mountSection.append(shellNavButton({
          key: `mine:board:${board.id}`,
          name: String(board.name || '未命名资源库'),
          icon: String(board.icon || 'library'),
          count: '',
          active: selected === `mine:board:${board.id}`,
          hasChildren: false,
        }));
      });
    }
    mainItems.append(mountSection);

    mainGroup.append(mainHeading, mainItems);
    fragment.append(mainGroup);
    categories.replaceChildren(fragment);
    // 【QIN-603 AC3】图标替换只扫刚重建的侧栏容器：createIcons() 不带 root 会遍历整个文档，
    // 外壳上每一行表格/按钮的 [data-lucide] 都被重扫一遍，是这次点击里最贵的一段。
    window.lucide?.createIcons({root: categories});
    if (focused !== null) {
      categories.querySelector(`[data-asset-tree-entry="${CSS.escape(focused)}"]`)?.focus();
    }
  }

  // 点击外壳侧栏入口：直接调用内嵌页桥接，选中态先本地乐观更新。
  async function activateTreeEntry(key) {
    const selectedId = String(key || '');
    updateSidebarSelection(selectedId);
    syncOverviewSelection(selectedId);
    try {
      const bridge = frame?.contentWindow?.GWAssetTreeBridge;
      if (!bridge?.activate) throw new Error('资产库尚未就绪，请刷新页面。');
      bridge.activate(selectedId);
    } catch (error) {
      updateSidebarSelection('');
      setVaultStatus(error.message);
    }
  }

  // 初始与兜底拉取：iframe 加载完成后主动取一次快照，后续以推送为准。
  function requestSidebarSnapshot() {
    try {
      const bridge = frame?.contentWindow?.GWAssetTreeBridge;
      if (bridge?.snapshot) applyTreeSnapshot(bridge.snapshot());
    } catch (_) {}
  }

  function openRequestedAsset() {
    const assetId = new URLSearchParams(location.search).get('asset_id');
    if (!assetId || !frame?.contentWindow) return;
    frame.contentWindow.postMessage({ type: 'asset-global-search', asset_id: assetId }, location.origin);
  }
  async function openCreateAssetLibrary() {
    try {
      const button = await waitForControl('#assetBoardTabs [data-board-create]');
      button.click();
    } catch (error) { setVaultStatus(error.message); }
  }

  async function openAssetSettings() {
    try {
      const button = await waitForControl('#assetBoardTabs [data-board-settings-open]');
      button.click();
    } catch (error) { setVaultStatus(error.message); }
  }

  // 【QIN-680】外壳左栏页脚「建议」入口：经同源 postMessage 通知内嵌页打开既有治理抽屉，
  // 抽屉渲染、清单合同与首屏不请求策略都留在 iframe 内，只搬家入口。
  function openGovernanceFromShell(trigger) {
    const target = document.getElementById('assetVaultFrame');
    if (!target?.contentWindow) { setVaultStatus('资产库尚未就绪，请刷新页面。'); return; }
    try {
      target.contentWindow.postMessage({type: 'gw-shell-governance-open', version: 1}, location.origin);
    } catch (_) { setVaultStatus('无法打开治理建议，请刷新页面。'); }
  }

  // 【QIN-533】中栏智能筛选页下线，本入口只负责开关「目录层级」机架（保留对外名称）
  function toggleSmartFilter() {
    const doc = manager();
    const panel = doc?.getElementById('registryFacetPopover');
    const root = doc?.getElementById('assetManagerRoot');
    if (!panel || !root) { setVaultStatus('目录层级尚未就绪，请刷新页面。'); return; }
    if (panel.hasAttribute('popover')) {
      if (panel.matches(':popover-open')) panel.hidePopover();
      else panel.showPopover();
      return;
    }
    root.classList.toggle('asset-registry-filters-collapsed');
  }

  // 【QIN-547】「上传资源」看板已并入收集箱：外壳上传入口改为进入收集箱再触发其上传按钮。
  async function uploadAsset() {
    try {
      const available = manager()?.querySelector('[data-inbox-upload]');
      if (available) { available.click(); return; }
      const node = await waitForControl('[data-asset-tree-node="mine:inbox"]');
      node.click();
      const upload = await waitForControl('[data-inbox-upload]');
      setVaultStatus('收集箱已打开');
      upload.focus();
    } catch (error) { setVaultStatus(error.message); }
  }

  function initFrame() {
    const doc = manager();
    if (!doc?.body) { setVaultStatus('资产库加载失败，请刷新页面。'); return; }
    const current = new URL(doc.URL);
    if (current.protocol === 'about:') return;
    if (current.origin === location.origin && current.pathname === '/static/episode-pipeline.html') {
      const target = new URL('/static/pages/workshop.html', location.origin);
      for (const key of ['project_id', 'pipeline_id']) {
        if (current.searchParams.has(key)) target.searchParams.set(key, current.searchParams.get(key));
      }
      target.searchParams.set('step', 'script');
      location.assign(target.href);
      return;
    }
    waitForControl('#assetBoardTabs [data-tab="registry"]').then(() => {
      setVaultStatus('');
      mirrorFrameDegradation();
      openRequestedAsset();
      requestSidebarSnapshot();
    }).catch(error => { setVaultStatus(error.message); });
  }
  let boundCategories = null;
  let categoriesContextMenuHandler = null;
  function bindElements() {
    frame = document.getElementById('assetVaultFrame');
    status = document.getElementById('assetVaultStatus');
    categories = document.getElementById('assetCategories');
    if (categories !== boundCategories) {
      if (boundCategories && categoriesContextMenuHandler) {
        boundCategories.removeEventListener('contextmenu', categoriesContextMenuHandler);
      }
      boundCategories = categories;
      if (boundCategories) {
        categoriesContextMenuHandler = (e) => { e.preventDefault(); };
        boundCategories.addEventListener('contextmenu', categoriesContextMenuHandler);
      } else {
        categoriesContextMenuHandler = null;
      }
    }
    const nextCreateButton = document.getElementById('assetSidebarCreate');
    if (nextCreateButton !== createButton) {
      createButton?.removeEventListener('click', createButtonClickHandler);
      createButton = nextCreateButton;
      createButtonClickHandler = createButton ? event => event.stopPropagation() : null;
      createButton?.addEventListener('click', createButtonClickHandler);
    }
    if (!frame) return false;
    if (boundFrame !== frame) {
      if (boundFrame && frameLoadHandler) boundFrame.removeEventListener('load', frameLoadHandler);
      frameLoadHandler = initFrame;
      frame.addEventListener('load', frameLoadHandler);
      boundFrame = frame;
    }
    return true;
  }

  function syncFrameSource() {
    if (!frame) return;
    const source = new URL(frame.dataset.src || '/static/asset-manager.html?embedded=1&vault=1', location.origin);
    const contextParams = new URLSearchParams(location.search);
    source.searchParams.delete('project_id');
    for (const key of ['pipeline_id', 'asset_id']) {
      if (contextParams.has(key)) source.searchParams.set(key, contextParams.get(key));
    }
    source.hash = location.hash;
    if (frame.dataset.gwBoundSrc !== source.href) {
      frame.dataset.gwBoundSrc = source.href;
      // 【QIN-573 AC1】幂等赋值：若已有相符的初始 src，不重复赋值避免子帧二次重载
      try {
        const currentHref = frame.getAttribute('src') || frame.src || '';
        const currentUrl = new URL(currentHref, location.origin);
        if (currentUrl.href !== source.href) {
          frame.src = source.href;
        }
      } catch (_) {
        frame.src = source.href;
      }
    }
  }

  // 资产库是全局入口，清除遗留工程参数，不读取或改写项目记忆。
  function settleProjectContext() {
    try {
      const url = new URL(location.href);
      if (!url.searchParams.has('project_id')) return;
      url.searchParams.delete('project_id');
      history.replaceState({}, '', url.toString());
    } catch (_) {}
  }

  function rebind() {
    window.GWUnassignedInbox?.refreshEntry();
    initSidebarCollapseState();
    if (!bindElements()) return;
    mirrorFrameDegradation();
    syncFrameSource();
    void settleProjectContext();
    if (frame.contentDocument?.readyState === 'complete') initFrame();
  }

  function saveBrowseStateBeforeRoute(event) {
    const currentFrame = document.getElementById('assetVaultFrame');
    if (!currentFrame) return;
    if (event?.type === 'click') {
      const link = event.target?.closest?.('.nav-pill-btn[href]');
      if (!link) return;
      const target = new URL(link.getAttribute('href') || '', location.href);
      if (target.origin !== location.origin || target.pathname === location.pathname) return;
    }
    try {
      const browseSession = currentFrame.contentWindow?.GWAssetBrowseSession;
      if (event?.type === 'pagehide') browseSession?.save?.();
      else browseSession?.saveForRoute?.();
    } catch (_) {}
  }
  if (!window.__gwAssetBrowseRouteSaveBound
      && typeof document.addEventListener === 'function'
      && typeof window.addEventListener === 'function') {
    document.addEventListener('click', saveBrowseStateBeforeRoute, true);
    window.addEventListener('popstate', saveBrowseStateBeforeRoute, true);
    window.addEventListener('pagehide', saveBrowseStateBeforeRoute);
    window.__gwAssetBrowseRouteSaveBound = true;
  }

  // 【QIN-579】外壳全局整理交互：点击外部关闭右键菜单、Esc 退出浮层、Ctrl+Z 撤销
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('click', (e) => {
      if (!e.target.closest?.('#assetOrganizeMenu')) closeShellOrganizeMenu();
      if (e.target.closest?.('[data-asset-organize-undo-now]')) {
        document.getElementById('assetOrganizeToast')?.remove();
        organizeBridge()?.undoLast();
      }
    });
    document.addEventListener('keydown', (e) => {
      if (!document.getElementById('assetVaultFrame')?.offsetParent) return;
      if (e.key === 'Escape') {
        closeShellOrganizeMenu();
        activeShellDialogGen += 1;
        document.getElementById('assetOrganizeDialogOverlay')?.remove();
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        const tag = document.activeElement?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
          const bridge = organizeBridge();
          if (bridge?.hasUndo?.()) {
            e.preventDefault();
            bridge.undoLast();
          }
        }
      }
    });
  }

  function showIndexJobStatus(job) {
    const view = window.GWAssetJobStatus.view(job);
    setVaultStatus(view);
    return view;
  }

  // 【QIN-590】资产库左侧栏展开/收起与 Coverflow 自动收起铺满
  const SIDEBAR_COLLAPSED_KEY = 'gw:asset-sidebar-collapsed';
  let sidebarCollapsed = false;
  let previousStateBeforeCoverflow = false;
  let userManuallyToggledDuringCoverflow = false;
  let isCoverflowActive = false;

  function isSidebarCollapsed() {
    return Boolean(sidebarCollapsed);
  }

  function setSidebarCollapsed(collapsed, options = {}) {
    const next = Boolean(collapsed);
    sidebarCollapsed = next;
    const sidebar = document.getElementById('assetVaultSidebar');
    const toggleBtn = document.getElementById('assetSidebarToggle');

    sidebar?.classList.toggle('is-collapsed', next);
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-expanded', String(!next));
      const title = next ? '展开侧栏' : '收起侧栏';
      toggleBtn.title = title;
      toggleBtn.setAttribute('aria-label', title);
      const iconName = next ? 'panel-left-open' : 'panel-left-close';
      const existingIcon = toggleBtn.querySelector('i, svg');
      if (existingIcon) {
        existingIcon.setAttribute('data-lucide', iconName);
        if (typeof lucide !== 'undefined' && typeof lucide.createIcons === 'function') {
          lucide.createIcons({root: toggleBtn});
        }
      }
    }

    if (isCoverflowActive && options.manual) {
      userManuallyToggledDuringCoverflow = true;
    }

    if (!options.isCoverflowAuto) {
      try {
        localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next));
      } catch (_) {}
    }

    // 【QIN-594 AC3】侧栏折叠/展开通知内嵌页重排网格，折叠过渡动画结束后强制重测一次
    const notifyGridRelayout = () => {
      try {
        const frameWin = frame?.contentWindow;
        if (frameWin) {
          if (typeof frameWin.GWAssetVirtualGridHost?.relayout === 'function') {
            frameWin.GWAssetVirtualGridHost?.relayout();
          }
          if (typeof frameWin.dispatchEvent === 'function') {
            frameWin.dispatchEvent(new CustomEvent('gw:asset-sidebar-collapsed', { detail: { collapsed: next } }));
          }
        }
      } catch (_) {}
    };
    notifyGridRelayout();
    if (typeof setTimeout === 'function') {
      setTimeout(notifyGridRelayout, 200);
    }
  }

  function toggleSidebarCollapse() {
    setSidebarCollapsed(!sidebarCollapsed, { manual: true });
  }

  function initSidebarCollapseState() {
    let saved = false;
    try {
      saved = localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === 'true';
    } catch (_) {}
    setSidebarCollapsed(saved, { isInitial: true });
  }

  function handleCoverflowOpen(detail) {
    const mode = String(detail?.mode || 'fullscreen').toLowerCase();
    if (mode !== 'fullscreen') return;
    previousStateBeforeCoverflow = sidebarCollapsed;
    userManuallyToggledDuringCoverflow = false;
    isCoverflowActive = true;
    if (!sidebarCollapsed) {
      setSidebarCollapsed(true, { isCoverflowAuto: true });
    }
  }

  function handleCoverflowClose(detail) {
    const mode = String(detail?.mode || 'fullscreen').toLowerCase();
    if (mode !== 'fullscreen') return;
    isCoverflowActive = false;
    if (userManuallyToggledDuringCoverflow) {
      return;
    }
    setSidebarCollapsed(previousStateBeforeCoverflow, { isCoverflowAuto: true });
  }

  // 【QIN-566 / QIN-590】内嵌页每次树状态与 Coverflow 变化调用宿主回调，外壳侧栏据此渲染与联动。
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('gw:asset-tree-toggle-empty', () => {
      if (lastTreeSnapshot) applyTreeSnapshot(lastTreeSnapshot);
    });
  }
  window.GWAssetTreeHost = Object.freeze({
    onTreeSnapshot: applyTreeSnapshot,
    onCoverflowOpen: handleCoverflowOpen,
    onCoverflowClose: handleCoverflowClose,
  });

  // 首屏与壳层部分路由返回时都走同一个幂等绑定入口；不重复执行顶层脚本。
  rebind();
  return {
    uploadAsset,
    openAssetSettings,
    openGovernanceFromShell,
    openCreateAssetLibrary,
    activateAssetBoard: activateTreeEntry,
    toggleSmartFilter,
    rebind,
    setVaultStatus,
    showIndexJobStatus,
    indexJobStatusView: window.GWAssetJobStatus.view,
    toggleSidebarCollapse,
    setSidebarCollapsed,
    isSidebarCollapsed,
  };
})();
