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

/** 全局统一回收站抽屉 */
(function (global) {
  'use strict';
  const gw = (global.GW = global.GW || {});
  const registry = (gw._projectsModules = gw._projectsModules || {});
  registry.createGlobalTrash = function createGlobalTrash(ctx) {
    const { state, globalTrashState, shared } = ctx;
    const { classifyFetchFailure, degradationMessage, extractErrorMessage, degradationNoticeHtml, esc, escHtml, formatTime, getProjectTypeMeta, rawNumber, showToast } = shared;
  function openGlobalTrashDrawer() {
    HardwareDeck.openDrawer('unifiedGlobalTrashDrawer');
    refreshGlobalTrash();
  }

  function switchGlobalTrashTab(tab) {
    globalTrashState.currentTab = tab;
    [['trashTabAll', 'all'], ['trashTabProjects', 'projects'], ['trashTabAssets', 'assets'], ['trashTabCanvases', 'canvases']].forEach(([id, value]) => {
      document.getElementById(id)?.setAttribute('aria-pressed', String(tab === value));
    });
    const btnAll = document.getElementById('trashTabAll');
    const btnProj = document.getElementById('trashTabProjects');
    const btnAssets = document.getElementById('trashTabAssets');
    const btnCanvas = document.getElementById('trashTabCanvases');

    if (btnAll) btnAll.className = tab === 'all' ? 'hw-btn btn-size-sm engaged px-2.5 py-0.5 cursor-pointer filter-pill-btn' : 'hw-btn btn-size-sm px-2.5 py-0.5 text-slate-400 cursor-pointer filter-pill-btn';
    if (btnProj) btnProj.className = tab === 'projects' ? 'hw-btn btn-size-sm engaged px-2.5 py-0.5 cursor-pointer filter-pill-btn' : 'hw-btn btn-size-sm px-2.5 py-0.5 text-slate-400 cursor-pointer filter-pill-btn';
    if (btnAssets) btnAssets.className = tab === 'assets' ? 'hw-btn btn-size-sm engaged px-2.5 py-0.5 cursor-pointer filter-pill-btn' : 'hw-btn btn-size-sm px-2.5 py-0.5 text-slate-400 cursor-pointer filter-pill-btn';
    if (btnCanvas) btnCanvas.className = tab === 'canvases' ? 'hw-btn btn-size-sm engaged px-2.5 py-0.5 cursor-pointer filter-pill-btn' : 'hw-btn btn-size-sm px-2.5 py-0.5 text-slate-400 cursor-pointer filter-pill-btn';

    renderGlobalTrash();
  }

  async function refreshGlobalTrash() {
    try {
      const response = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)('/api/asset-registry/governance/overview', { credentials: 'same-origin' });
      if (!response.ok) {
        // 显式降级：治理总览未接入 / 不可用时清空并如实标记，不保留旧数据假装成功。
        const failure = await classifyFetchFailure(response);
        globalTrashState.projects = [];
        globalTrashState.assets = [];
        globalTrashState.canvases = [];
        globalTrashState.degradation = { kind: failure.kind, message: failure.message };
        ['trashCountAll', 'trashCountProjects', 'trashCountAssets', 'trashCountCanvases'].forEach(id => {
          const el = document.getElementById(id);
          if (el) el.textContent = '—';
        });
        const badge = document.getElementById('topbarTrashBadge');
        if (badge) badge.style.display = 'none';
        renderGlobalTrash();
        return;
      }
      const data = await response.json();
      const recycleResponse = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)('/api/asset-registry/recycle-bin', { credentials: 'same-origin' });
      if (!recycleResponse.ok) throw new Error('素材回收站读取失败');
      const recycleData = await recycleResponse.json();
      globalTrashState.registryRevision = recycleData.revision;
      globalTrashState.projects = (Array.isArray(data.projects) ? data.projects : [])
        .filter(item => item && (item.deleted_at != null || item.deleted_entity_id));
      const registryAssets = (Array.isArray(recycleData.assets) ? recycleData.assets : []).map(entry => ({
        ...entry.payload,
        id: entry.entry_id,
        deleted_at: entry.deleted_at,
        registry_recycle: true
      }));
      globalTrashState.assets = [...(Array.isArray(data.assets) ? data.assets : []), ...registryAssets];
      globalTrashState.canvases = Array.isArray(data.canvases) ? data.canvases : [];
      globalTrashState.degradation = null;

      globalTrashState.initialized = true;

      // 更新数量徽章
      const countProj = globalTrashState.projects.length;
      const countAssets = globalTrashState.assets.length;
      const countCanvases = globalTrashState.canvases.length;
      const totalTrash = countProj + countAssets + countCanvases;
      const elDrawerCountAll = document.getElementById('trashCountAll');
      const elDrawerCountProj = document.getElementById('trashCountProjects');
      const elDrawerCountAssets = document.getElementById('trashCountAssets');
      const elDrawerCountCanvases = document.getElementById('trashCountCanvases');
      const elTopBadge = document.getElementById('topbarTrashBadge');

      if (elDrawerCountProj) elDrawerCountProj.textContent = countProj;
      if (elDrawerCountAll) elDrawerCountAll.textContent = totalTrash;
      if (elDrawerCountAssets) elDrawerCountAssets.textContent = countAssets;
      if (elDrawerCountCanvases) elDrawerCountCanvases.textContent = countCanvases;
      if (elTopBadge) {
        elTopBadge.textContent = totalTrash;
        elTopBadge.style.display = totalTrash > 0 ? 'inline-block' : 'none';
      }

      renderGlobalTrash();
    } catch (e) {
      console.warn('全局回收站刷新失败（网络异常）:', e);
      globalTrashState.projects = [];
      globalTrashState.assets = [];
      globalTrashState.canvases = [];
      globalTrashState.degradation = { kind: 'service_unavailable', message: degradationMessage('service_unavailable', 0) };
      ['trashCountAll', 'trashCountProjects', 'trashCountAssets', 'trashCountCanvases'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.textContent = '—';
      });
      renderGlobalTrash();
    }
  }

  function renderGlobalTrash() {
    const container = document.getElementById('globalTrashContainer');
    if (!container) return;

    const tab = globalTrashState.currentTab;

    // 显式降级：治理总览未接入 / 不可用时，不得显示「回收站为空」这类结论。
    if (globalTrashState.degradation) {
      container.innerHTML = degradationNoticeHtml(
        globalTrashState.degradation,
        '治理总览不可用；无法确认回收站内容，请勿据此判断「没有删除项」。'
      );
      window.lucide?.createIcons();
      return;
    }

    if (tab === 'all') {
      const groups = [['projects', '项目', globalTrashState.projects], ['canvases', '画布', globalTrashState.canvases], ['assets', '资产', globalTrashState.assets]];
      container.innerHTML = groups.map(([kind, label, list]) => `<section class="space-y-1.5"><h4 class="gw-type-body-md font-mono text-slate-400">${label} · ${list.length}</h4>${list.length ? `<div class="space-y-1.5">${list.map(item => `<div class="bay-inset p-2.5 rounded-xl border border-white/5 flex items-center justify-between"><span class="gw-type-body-md text-slate-200 truncate">${esc(item.name || item.title || item.id)}</span><span class="gw-type-body-md font-mono text-slate-500">${formatTime(item.deleted_at)}</span></div>`).join('')}</div>` : '<div class="gw-type-body-md text-slate-600 font-mono">暂无删除内容</div>'}</section>`).join('');
    } else if (tab === 'projects') {
      const list = globalTrashState.projects;
      if (list.length === 0) {
        container.innerHTML = `
          <div class="bay-inset p-8 text-center text-slate-500 font-mono gw-type-body-sm rounded-xl">
            <i data-lucide="check-circle-2" class="w-7 h-7 mx-auto mb-2 text-emerald-400/60"></i>
            <div>制片工程隔离池为空，暂无已移入工程</div>
          </div>
        `;
      } else {
        container.innerHTML = list.map(p => {
          const typeMeta = getProjectTypeMeta(p.project_type);
          const restoreAction = p.recycle_entry_id
            ? `WorkbenchProjects.restoreProjectContentFromTrash('${esc(p.recycle_entry_id)}')`
            : `WorkbenchProjects.confirmAction('restore', '${esc(p.id)}', '${esc(p.name)}', ${p.version || 1})`;
          return `
            <div class="bay-inset p-3 rounded-xl border border-white/5 hover:border-red-500/30 transition flex items-center justify-between">
              <div class="min-w-0 flex-1 pr-3">
                <div class="flex items-center space-x-2">
                  <span class="w-1.5 h-1.5 rounded-full bg-red-400"></span>
                  <h4 class="gw-type-section text-slate-100 truncate">${esc(p.name)}</h4>
                  <span class="gw-type-body-sm font-mono px-1.5 py-0.5 rounded bg-red-500/15 text-red-400 border border-red-500/30">工程隔离</span>
                  <span class="gw-type-body-sm font-mono text-slate-400">${typeMeta.label}</span>
                </div>
                <div class="gw-type-body-sm font-mono text-slate-400 mt-1 flex items-center space-x-3">
                  <span>镜头: ${(rawNumber(p.scenes) === null || rawNumber(p.shots) === null) ? '—' : `${rawNumber(p.scenes)}场/${rawNumber(p.shots)}镜`}</span>
                  <span>隔离时间: ${formatTime(p.deleted_at)}</span>
                  <span>ID: ${esc(p.id)}</span>
                </div>
              </div>
              <button class="hw-btn hw-btn-sm hw-btn-gold flex items-center space-x-1 cursor-pointer transition shrink-0"
                      onclick="${restoreAction}"
                      title="一键安全恢复该工程">
                <i data-lucide="rotate-ccw" class="w-3 h-3"></i>
                <span>安全恢复</span>
              </button>
            </div>
          `;
        }).join('');
      }
    } else if (tab === 'assets') {
      const list = globalTrashState.assets;
      if (list.length === 0) {
        container.innerHTML = `
          <div class="bay-inset p-8 text-center text-slate-500 font-mono gw-type-body-sm rounded-xl">
            <i data-lucide="check-circle-2" class="w-7 h-7 mx-auto mb-2 text-emerald-400/60"></i>
            <div>素材库隔离池为空，暂无软删除资产</div>
          </div>
        `;
      } else {
        container.innerHTML = list.map(a => `
          <div class="bay-inset p-3 rounded-xl border border-white/5 hover:border-[#dfc384]/30 transition flex items-center justify-between">
            <div class="min-w-0 flex-1 pr-3">
              <div class="flex items-center space-x-2">
                <span class="w-1.5 h-1.5 rounded-full bg-cyan-400"></span>
                <h4 class="gw-type-section text-slate-100 truncate">${esc(a.name)}</h4>
                <span class="gw-type-body-sm font-mono px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">${esc(a.type || 'RAW')}</span>
              </div>
              <div class="gw-type-body-sm font-mono text-slate-400 mt-1 flex items-center space-x-3">
                <span>大小: ${esc(a.size || '未知')}</span>
                <span>隔离时间: ${formatTime(a.deleted_at)}</span>
                <span class="truncate max-w-[120px]">哈希: ${esc(a.hash || 'sha256:...')}</span>
              </div>
            </div>
            <button class="hw-btn hw-btn-sm hw-btn-gold flex items-center space-x-1 cursor-pointer transition shrink-0"
                    onclick="WorkbenchProjects.restoreAssetFromTrash('${esc(a.id)}')"
                    title="恢复此素材到资产库">
              <i data-lucide="rotate-ccw" class="w-3 h-3"></i>
              <span>恢复素材</span>
            </button>
          </div>
        `).join('');
      }
    } else if (tab === 'canvases') {
      const list = globalTrashState.canvases;
      if (list.length === 0) {
        container.innerHTML = `
          <div class="bay-inset p-8 text-center text-slate-500 font-mono gw-type-body-sm rounded-xl">
            <i data-lucide="check-circle-2" class="w-7 h-7 mx-auto mb-2 text-emerald-400/60"></i>
            <div>工程画布隔离池为空，暂无软删除画布</div>
          </div>
        `;
      } else {
        container.innerHTML = list.map(c => `
          <div class="bay-inset p-3 rounded-xl border border-white/5 hover:border-purple-500/30 transition flex items-center justify-between">
            <div class="min-w-0 flex-1 pr-3">
              <div class="flex items-center space-x-2">
                <span class="w-1.5 h-1.5 rounded-full bg-purple-400"></span>
                <h4 class="gw-type-section text-slate-100 truncate">${esc(c.name)}</h4>
                <span class="gw-type-body-sm font-mono px-1.5 py-0.5 rounded bg-purple-500/15 text-purple-300 border border-purple-500/30">画布节点</span>
              </div>
              <div class="gw-type-body-sm font-mono text-slate-400 mt-1 flex items-center space-x-3">
                <span>节点规模: ${rawNumber(c.nodes_count) === null ? '未接入' : `${rawNumber(c.nodes_count)} Nodes`}</span>
                <span>隔离时间: ${formatTime(c.deleted_at)}</span>
              </div>
            </div>
            <button class="hw-btn hw-btn-sm hw-btn-gold flex items-center space-x-1 cursor-pointer transition shrink-0"
                    onclick="WorkbenchProjects.restoreCanvasFromTrash('${esc(c.id)}')"
                    title="恢复此画布到分镜画布台">
              <i data-lucide="rotate-ccw" class="w-3 h-3"></i>
              <span>恢复画布</span>
            </button>
          </div>
        `).join('');
      }
    }

    window.lucide?.createIcons();
  }

  // 18. 恢复素材库资产
  async function restoreAssetFromTrash(id) {
    // 显式降级：失败不本地伪造成功。
    try {
      const asset = globalTrashState.assets.find(item => item.id === id);
      const url = asset?.registry_recycle
        ? `/api/asset-registry/recycle-bin/${encodeURIComponent(id)}/restore`
        : `/api/asset-registry/governance/asset-trash/${encodeURIComponent(id)}/restore`;
      const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expected_version: globalTrashState.registryRevision })
      });
      if (!res.ok) {
        const failure = await classifyFetchFailure(res);
        showToast(failure.kind === 'not_integrated' ? '素材恢复接口未接入' : ('恢复失败：' + failure.message), 'error');
        return;
      }
    } catch (e) {
      showToast(degradationMessage('service_unavailable', 0), 'error');
      return;
    }

    globalTrashState.assets = globalTrashState.assets.filter(a => a.id !== id);
    showToast('素材已安全恢复至素材库', 'success');
    refreshGlobalTrash();
  }

  async function restoreProjectContentFromTrash(entryId) {
    try {
      const response = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)(`/api/asset-registry/project-recycle/${encodeURIComponent(entryId)}/restore`, { method: 'POST', credentials: 'same-origin' });
      if (!response.ok) throw new Error('项目内容恢复失败');
      showToast('项目内容已恢复', 'success');
      await refreshGlobalTrash();
    } catch (error) {
      showToast(error.message || '项目内容恢复失败', 'danger');
    }
  }

  // 19. 恢复工程画布
  async function restoreCanvasFromTrash(id) {
    // 显式降级：失败不本地伪造成功。
    try {
      const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)(`/api/canvases/${encodeURIComponent(id)}/restore`, {
        method: 'POST',
        credentials: 'same-origin'
      });
      if (!res.ok) {
        const failure = await classifyFetchFailure(res);
        showToast(failure.kind === 'not_integrated' ? '画布恢复接口未接入' : ('恢复失败：' + failure.message), 'error');
        return;
      }
    } catch (e) {
      showToast(degradationMessage('service_unavailable', 0), 'error');
      return;
    }

    globalTrashState.canvases = globalTrashState.canvases.filter(c => c.id !== id);
    showToast('工程画布已安全恢复至分镜台', 'success');
    refreshGlobalTrash();
  }

  // 10. 键盘快捷键监听：按“·”（Backquote 点号键）进入当前选中项目的影视工坊
    return { openGlobalTrashDrawer, switchGlobalTrashTab, refreshGlobalTrash, renderGlobalTrash, restoreAssetFromTrash, restoreProjectContentFromTrash, restoreCanvasFromTrash };
  };
})(window);
