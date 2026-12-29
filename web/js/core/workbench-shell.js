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

(function () {
  'use strict';
  const ROUTES = {
    'index.html': 'index.html', 'projects.html': 'projects.html', 'workshop.html': 'production.html',
    'production.html': 'production.html', 'storyboard.html': 'storyboard.html?view=canvas',
    'agents.html': 'agents.html', 'assets.html': 'assets.html', 'collab.html': 'collab.html',
    'workflow-workbench.html': 'workflow-workbench.html', 'settings.html': 'settings.html'
  };
  function normalizeLegacyWorkshopUrl(rawUrl) {
    const url = rawUrl instanceof URL ? new URL(rawUrl.href) : new URL(String(rawUrl || ''), location.href);
    if (!url.pathname.endsWith('/workshop.html')) return url.href;
    const next = new URL('/static/pages/production.html', location.origin);
    const whitelist = ['project_id', 'pipeline_id', 'step', 'stage'];
    for (const key of whitelist) {
      const value = url.searchParams.get(key);
      if (value !== null && value !== '') next.searchParams.set(key, value);
    }
    if (!next.searchParams.has('stage') && next.searchParams.get('step') === 'episodes') {
      next.searchParams.set('stage', 'L0');
    }
    return next.href;
  }
  const STARTUP_PAGE_ROUTES = Object.freeze({
    index: 'index.html',
    projects: 'projects.html',
    storyboard: 'storyboard.html?view=canvas'
  });
  const WORKBENCH_PREFERENCES_KEY = 'workbench_preferences';
  // 部分路由会移除旧的 script 节点，但不会撤销浏览器已经建立的全局绑定。
  // 以稳定指纹去重，避免外部脚本重复副作用和内联 const 重复声明。
  const executedRouteScriptKeys = new Set();
  let workshopRouteBootstrapped = false;
  let globalTrashLoadPromise = null;
  let recyclerDirectoryClickTimer = 0;
  let recyclerDirectoryModalReturnFocus = null;
  const RECYCLER_DEFAULT_PATH = 'data/registry_uploads/god-recycler（系统受管默认目录）';
  // popstate 时 location 已经改变，保留实际仍挂载的控制器地址。
  let mountedRouteHref = location.href;
  let activeRouteWorkspace = null;
  let assetRouteWorkspace = null;
  let routeNavigationGeneration = 0;

  function globalTrashDrawerMarkup() {
    return document.getElementById('unifiedGlobalTrashDrawer');
  }

  function setGlobalTrashDirectoryTitle(path) {
    const button = document.querySelector('[data-gw-recycler-change]');
    if (!button) return;
    const effective = path || RECYCLER_DEFAULT_PATH;
    button.title = `当前回收站路径：${effective}（双击按钮可恢复默认）`;
    button.setAttribute('aria-label', `更改回收站目录。当前路径：${effective}。双击恢复默认`);
  }

  async function loadGlobalTrashDirectoryTitle() {
    try {
      const response = await fetch('/api/storage-settings', {credentials: 'same-origin'});
      if (!response.ok) return;
      const settings = await response.json();
      const root = String(settings.dirs?.trash || '').trim();
      const separator = root.includes('\\') ? '\\' : '/';
      const mode = localStorage.getItem('gw_recycler_mode') || 'managed';
      const fallback = mode === 'source' ? '跟随素材来源盘符：<素材源目录>/god-recycler' : RECYCLER_DEFAULT_PATH;
      setGlobalTrashDirectoryTitle(root ? `${root.replace(/[\\/]+$/, '')}${separator}god-recycler` : fallback);
    } catch (_) {}
  }

  async function loadProjectsController() {
    if (window.WorkbenchProjects) return;
    const existing = [...document.scripts].find(script => script.src.includes('/static/js/controllers/projects-controller.js'));
    if (existing) {
      await new Promise(resolve => {
        if (window.WorkbenchProjects) return resolve();
        existing.addEventListener('load', resolve, {once: true});
        existing.addEventListener('error', resolve, {once: true});
      });
      return;
    }
    await new Promise(resolve => {
      const script = document.createElement('script');
      script.src = '/static/js/controllers/projects-controller.js?v=qin-526';
      script.dataset.gwGlobalTrashController = '1';
      script.onload = resolve;
      script.onerror = resolve;
      document.body.appendChild(script);
    });
  }

  async function ensureGlobalTrashDrawer() {
    if (globalTrashDrawerMarkup()) return true;
    if (!globalTrashLoadPromise) {
      globalTrashLoadPromise = (async () => {
        try {
          const response = await fetch('/static/pages/projects.html', {credentials: 'same-origin'});
          if (!response.ok) throw new Error(`回收站组件读取失败（HTTP ${response.status}）`);
          const html = await response.text();
          const doc = new DOMParser().parseFromString(html, 'text/html');
          const drawer = doc.getElementById('unifiedGlobalTrashDrawer');
          const backdrop = doc.getElementById('unifiedGlobalTrashDrawer-backdrop');
          if (!drawer || !backdrop) throw new Error('回收站组件不完整');
          [backdrop, drawer].forEach(node => {
            node.dataset.gwGlobalTrashShared = '1';
            document.body.appendChild(document.importNode(node, true));
          });
          if (!document.querySelector('link[data-gw-global-trash-styles]')) {
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = '/static/css/pages/projects.css';
            link.dataset.gwGlobalTrashStyles = '1';
            document.head.appendChild(link);
          }
          await loadProjectsController();
          return Boolean(window.WorkbenchProjects);
        } catch (error) {
          console.warn('[GW shell] global trash load failed', error);
          window.GWWorkbenchShell?.showMessage?.(error.message || '回收站暂时无法打开');
          return false;
        } finally {
          globalTrashLoadPromise = null;
        }
      })();
    }
    return globalTrashLoadPromise;
  }

  async function openGlobalTrashDrawer() {
    if (!await ensureGlobalTrashDrawer()) return false;
    if (!window.WorkbenchProjects || !window.HardwareDeck?.openDrawer) {
      showRecyclerMessage('回收站暂不可用', '当前页面组件尚未完成初始化，请稍后重试。');
      return false;
    }
    window.WorkbenchProjects.openGlobalTrashDrawer();
    void loadGlobalTrashDirectoryTitle();
    return true;
  }

  async function storageJson(path, options = {}) {
    const response = await fetch(path, {credentials: 'same-origin', ...options});
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const detail = payload.detail && typeof payload.detail === 'object' ? payload.detail : {};
      const error = new Error(detail.message || (typeof payload.detail === 'string' ? payload.detail : `请求失败（HTTP ${response.status}）`));
      error.status = response.status;
      error.code = detail.code || '';
      throw error;
    }
    return payload;
  }

  function createRecyclerModal(title, content, onDismiss) {
    document.getElementById('gwRecyclerModal')?.remove();
    recyclerDirectoryModalReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overlay = document.createElement('div');
    overlay.id = 'gwRecyclerModal';
    overlay.className = 'gw-recycler-modal-backdrop';
    overlay.innerHTML = `<section class="gw-recycler-modal" role="dialog" aria-modal="true" aria-labelledby="gwRecyclerModalTitle" tabindex="-1" data-floating-content>
      <header><h2 id="gwRecyclerModalTitle">${title}</h2><button type="button" data-recycler-dismiss aria-label="关闭">×</button></header>
      ${content}
    </section>`;
    document.body.appendChild(overlay);
    const dialog = overlay.querySelector('.gw-recycler-modal');
    let dismissed = false;
    const close = () => {
      if (dismissed) return;
      dismissed = true;
      document.removeEventListener('keydown', onKeydown, true);
      overlay.remove();
      recyclerDirectoryModalReturnFocus?.focus?.();
      recyclerDirectoryModalReturnFocus = null;
      onDismiss?.();
    };
    const onKeydown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== 'Tab' || !dialog) return;
      const items = [...dialog.querySelectorAll('button:not(:disabled),input:not(:disabled),[href],[tabindex]:not([tabindex="-1"])')];
      if (!items.length) { event.preventDefault(); dialog.focus(); return; }
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
    overlay.querySelectorAll('[data-recycler-dismiss]').forEach(button => button.addEventListener('click', close));
    document.addEventListener('keydown', onKeydown, true);
    requestAnimationFrame(() => (dialog?.querySelector('input,button') || dialog)?.focus());
    return {overlay, dialog, close};
  }

  async function applyRecyclerDirectory(path) {
    if (path) {
      let roots = await storageJson('/api/storage-settings/roots');
      try {
        await storageJson('/api/storage-settings/roots', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({path, expected_version: roots.revision})
        });
      } catch (error) {
        if (error.code !== 'ALLOWED_ROOT_ALREADY_REGISTERED') throw error;
        roots = await storageJson('/api/storage-settings/roots');
        const exactMatch = (roots.roots || []).some(root => root.active && String(root.path || '').replace(/[\\/]+$/, '') === path.replace(/[\\/]+$/, ''));
        if (!exactMatch) throw error;
      }
    }
    const current = await storageJson('/api/storage-settings');
    const dirs = {...(current.dirs || {}), trash: path};
    const updated = await storageJson('/api/storage-settings', {
      method: 'PATCH',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({dirs, expected_version: current.revision})
    });
    await loadGlobalTrashDirectoryTitle();
    return updated;
  }

  async function changeRecyclerDirectory(options = {}) {
    let current;
    try {
      current = await storageJson('/api/storage-settings');
    } catch (error) {
      showRecyclerMessage('无法读取回收站设置', error.message);
      return null;
    }
    return new Promise(resolve => {
      let settled = false;
      const finish = value => {
        if (settled) return;
        settled = true;
        modal.close();
        resolve(value);
      };
      const modal = createRecyclerModal('更改回收站目录', `<div class="gw-recycler-modal-body">
        <label for="gwRecyclerPath">服务器上的绝对目录</label>
        <div class="gw-recycler-path-row"><input id="gwRecyclerPath" type="text" autocomplete="off" value="${String(current.dirs?.trash || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}" placeholder="例如 /mnt/media/Trash 或 D:\\Media\\Trash"><button type="button" class="hw-btn" data-recycler-native>服务器文件夹选择器</button></div>
        <p class="gw-recycler-modal-help">确认后系统会先将目录登记到允许根，再保存“god-recycler”回收位置。远程会话或无图形环境可直接填写服务器目录。</p>
        <p class="gw-recycler-modal-error" role="alert" data-recycler-error hidden></p>
        <footer><button type="button" class="hw-btn" data-recycler-cancel>取消</button><button type="button" class="hw-btn hw-btn-gold" data-recycler-apply>确认更改</button></footer>
      </div>`, () => { if (!settled) { settled = true; resolve(null); } });
      const errorNode = modal.overlay.querySelector('[data-recycler-error]');
      modal.overlay.querySelector('[data-recycler-cancel]')?.addEventListener('click', () => finish(null));
      modal.overlay.querySelector('[data-recycler-native]')?.addEventListener('click', async event => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
          const result = await storageJson('/api/settings/directories/pick-native', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({title: '选择回收站目录', initial_dir: modal.overlay.querySelector('#gwRecyclerPath')?.value || null})
          });
          if (result.status === 'selected' && result.path) modal.overlay.querySelector('#gwRecyclerPath').value = result.path;
          if (result.status === 'unavailable') {
            errorNode.textContent = `服务器选择器不可用（${result.reason || '未知原因'}），请直接填写服务器绝对目录。`;
            errorNode.hidden = false;
          }
        } catch (error) {
          errorNode.textContent = `${error.message}；请直接填写服务器绝对目录。`;
          errorNode.hidden = false;
        } finally { button.disabled = false; }
      });
      modal.overlay.querySelector('[data-recycler-apply]')?.addEventListener('click', async event => {
        const button = event.currentTarget;
        const path = String(modal.overlay.querySelector('#gwRecyclerPath')?.value || '').trim();
        if (!path || !(/^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(path))) {
          errorNode.textContent = '请输入有效的服务器绝对目录。';
          errorNode.hidden = false;
          return;
        }
        button.disabled = true;
        errorNode.hidden = true;
        try {
          await applyRecyclerDirectory(path);
          finish({saved: true, path});
          if (!options.quiet) showRecyclerMessage('回收站目录已更新', `${path} 下的 god-recycler 将接收新软删除素材。`);
        } catch (error) {
          errorNode.textContent = `保存失败：${error.message}`;
          errorNode.hidden = false;
          button.disabled = false;
        }
      });
    });
  }

  function showRecyclerMessage(title, message, confirmAction = null) {
    let settled = false;
    const modal = createRecyclerModal(title, `<div class="gw-recycler-modal-body"><p>${String(message).replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p><footer><button type="button" class="hw-btn hw-btn-gold" data-recycler-message-ok>${confirmAction ? '确认恢复默认' : '知道了'}</button></footer></div>`, () => {
      if (!settled) { settled = true; confirmAction?.(false); }
    });
    modal.overlay.querySelector('[data-recycler-message-ok]')?.addEventListener('click', async () => {
      if (settled) return;
      if (confirmAction) {
        const button = modal.overlay.querySelector('[data-recycler-message-ok]');
        button.disabled = true;
        try {
          await confirmAction(true);
          settled = true;
          modal.close();
        } catch (error) {
          const body = modal.overlay.querySelector('.gw-recycler-modal-body');
          const messageNode = body.querySelector('p');
          messageNode.textContent = `恢复失败：${error.message}`;
          button.disabled = false;
        }
      } else {
        settled = true;
        modal.close();
      }
    });
  }

  function confirmRecyclerDefault() {
    showRecyclerMessage('恢复默认回收站路径', '确认恢复默认回收站路径？将恢复为跟随素材源盘符。', async confirmed => {
      if (confirmed) {
        await applyRecyclerDirectory('');
        localStorage.setItem('gw_recycler_mode', 'source');
        localStorage.setItem('gw_recycler_setup_done', 'true');
        await loadGlobalTrashDirectoryTitle();
      }
    });
  }

  function bindGlobalTrash() {
    document.addEventListener('click', event => {
      const target = event.target;
      const button = target.closest?.('#topbarUnifiedTrashBtn');
      if (button) {
        event.preventDefault();
        event.stopPropagation();
        void openGlobalTrashDrawer();
        return;
      }
      const refreshButton = target.closest?.('[data-gw-recycler-refresh]');
      if (refreshButton) {
        event.preventDefault();
        event.stopPropagation();
        const refresh = window.WorkbenchProjects?.refreshGlobalTrash;
        if (typeof refresh !== 'function') {
          showRecyclerMessage('回收站暂不可用', '请重新打开回收站后重试。');
          return;
        }
        Promise.resolve(refresh.call(window.WorkbenchProjects)).catch(error => {
          showRecyclerMessage('回收站刷新失败', error?.message || '请稍后重试。');
        });
        return;
      }
      const clearButton = target.closest?.('[data-gw-recycler-clear]');
      if (clearButton) {
        event.preventDefault();
        event.stopPropagation();
        showRecyclerMessage('清空回收站', '清空功能尚未开放。当前条目仍可安全恢复。');
        return;
      }
      const directoryButton = target.closest?.('[data-gw-recycler-change]');
      if (!directoryButton) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.detail >= 2) {
        clearTimeout(recyclerDirectoryClickTimer);
        recyclerDirectoryClickTimer = 0;
        confirmRecyclerDefault();
      } else {
        clearTimeout(recyclerDirectoryClickTimer);
        recyclerDirectoryClickTimer = window.setTimeout(() => {
          recyclerDirectoryClickTimer = 0;
          void changeRecyclerDirectory();
        }, 250);
      }
    }, true);
  }

  window.GWWorkbenchShell = Object.freeze({
    openGlobalTrashDrawer,
    changeRecyclerDirectory,
    showMessage: showRecyclerMessage,
    refreshRecyclerDirectoryTitle: loadGlobalTrashDirectoryTitle,
    openStartupNotice
  });
  function routeScriptKey(script, baseURI = document.baseURI) {
    const type = (script.getAttribute('type') || '').trim().toLowerCase();
    const src = script.getAttribute('src');
    if (src) return `${type}|src:${new URL(src, baseURI || location.href).href}`;
    return `${type}|inline:${script.textContent || ''}`;
  }
  function seedInitialRouteScripts() {
    document.querySelectorAll('body > script').forEach(script => {
      if (!script.src || !script.src.includes('/static/js/core/workbench-shell.js')) {
        executedRouteScriptKeys.add(routeScriptKey(script));
      }
    });
    const pageName = location.pathname.split('/').pop() || 'index.html';
    workshopRouteBootstrapped = pageName === 'workshop.html';
  }
  function readWorkbenchPreferences() {
    try {
      const parsed = JSON.parse(localStorage.getItem(WORKBENCH_PREFERENCES_KEY) || '{}');
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (_) {
      return {};
    }
  }
  function startupHref(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    const mapped = STARTUP_PAGE_ROUTES[raw] || raw;
    try {
      const url = new URL(mapped, location.href);
      if (url.origin !== location.origin) return '';
      const pageName = url.pathname.split('/').pop() || 'index.html';
      if (!ROUTES[pageName]) return '';
      return `${url.pathname}${url.search}${url.hash}`;
    } catch (_) {
      return '';
    }
  }
  function rememberLastVisitedPage(href = location.href) {
    const target = startupHref(href);
    if (!target) return;
    try {
      const preferences = readWorkbenchPreferences();
      preferences.last_visited_page = target;
      localStorage.setItem(WORKBENCH_PREFERENCES_KEY, JSON.stringify(preferences));
    } catch (_) {}
  }
  function applyStartupPreference() {
    const current = new URL(location.href);
    const currentPage = current.pathname.split('/').pop() || 'index.html';
    // Direct page links remain authoritative. Startup preferences only apply
    // when the configured entry point has loaded the plain home route.
    if (currentPage !== 'index.html' || current.search) return false;
    const preferences = readWorkbenchPreferences();
    const restore = preferences.restore_page !== false;
    const target = startupHref(restore ? preferences.last_visited_page : preferences.default_page || 'index');
    if (!target || target === `${current.pathname}${current.search}${current.hash}`) return false;
    void navigate(target, false);
    return true;
  }
  function standardRightDeck() {
    const deck = document.querySelector('.topbar-master-deck .recessed-deck-slot');
    if (!deck || deck.children.length < 2) return;
    const nav = deck.querySelector(':scope > .deck-nav-cluster') || deck.firstElementChild;
    if (!nav) return;
    const right = deck.querySelector(':scope > .gw-shell-right') || document.createElement('div');
    const needsMarkup = !right.classList.contains('gw-shell-right');
    right.className = 'gw-shell-right';
    right.innerHTML = '<div class="gw-shell-fader"><span>FLUX</span><div class="hw-fader-track-horizontal gw-shell-fader-track"><div class="hw-fader-glow-bar" data-gw-gpu-util-fill style="width:0%"></div><div class="hw-fader-thumb-3d" data-gw-gpu-util-thumb style="left:0%"></div></div><span class="text-amber-300" data-gw-gpu-util title="真实数据源：GET /api/observability/health 的 gpu_telemetry（读取中）">读取中…</span></div><div class="gw-shell-fader"><span>VRAM</span><div class="hw-fader-track-horizontal gw-shell-fader-track"><div class="hw-fader-glow-bar" data-gw-gpu-vram-fill style="width:0%;background:linear-gradient(90deg,#38bdf8,#2dd4bf)"></div><div class="hw-fader-thumb-3d" data-gw-gpu-vram-thumb style="left:0%"></div></div><span class="text-amber-300" data-gw-gpu-vram title="真实数据源：GET /api/observability/health 的 gpu_telemetry（读取中）">读取中…</span></div><span class="h-4 w-px bg-white/10"></span><button type="button" id="topbarThemeToggleBtn" class="gw-shell-theme-toggle btn-hw-round" data-gw-theme-toggle data-gw-theme="dark" aria-pressed="true" aria-label="切换全局主题（当前暗色，点击切换为亮色）" title="当前暗色主题；点击切换为亮色"><span class="btn-hw-round-inner"><i data-lucide="moon" class="w-3.5 h-3.5"></i></span></button><span class="h-4 w-px bg-white/10"></span><button type="button" id="topbarUnifiedTrashBtn" class="gw-shell-trash btn-hw-round" title="统一回收站" aria-label="打开统一回收站"><span class="btn-hw-round-inner"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></span><span id="topbarTrashBadge" class="gw-shell-trash-badge" hidden>0</span></button><div class="h-4 w-px bg-white/10"></div><div class="hw-avatar-keycap btn-hw-round" title="认证状态未接入：点击打开认证中心查看真实登录状态" role="button" tabindex="0" aria-label="打开认证中心" data-gw-identity="unverified"><div class="hw-avatar-keycap-inner btn-hw-round-inner"><i data-lucide="shield-check" class="w-4 h-4 text-[#eddab3]"></i></div><span class="hw-avatar-keycap-status"></span></div>';
    if (needsMarkup) {
      [...deck.children].forEach(child => {
        if (child !== nav && child !== right) child.remove();
      });
      deck.appendChild(right);
    } else {
      [...deck.children].forEach(child => {
        if (child !== nav && child !== right) child.remove();
      });
    }
    // 顶栏推子是后注入的：用最近一次真实 GPU 读数立即回放，
    // 否则会一直停在「读取中」直到 15s 周期刷新（fake-degradation 空窗）。
    try {
      if (window.HardwareDeck && typeof window.HardwareDeck.applyGpuTelemetry === 'function') {
        window.HardwareDeck.applyGpuTelemetry(window.HardwareDeck.lastGpuCheck || null);
      }
    } catch (e) {}
    syncTopbarThemeButton();
    if (window.lucide?.createIcons) window.lucide.createIcons();
  }
  function injectTrash() {
    const deck = document.querySelector('.topbar-master-deck .recessed-deck-slot');
    if (!deck || deck.querySelector('.gw-shell-trash') || document.querySelector('#topbarUnifiedTrashBtn')) return;
    const right = deck.lastElementChild;
    if (!right) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'topbarUnifiedTrashBtn';
    button.className = 'gw-shell-trash btn-hw-round';
    button.title = '统一回收站';
    button.setAttribute('aria-label', '打开统一回收站');
    button.innerHTML = '<span class="btn-hw-round-inner"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></span><span class="gw-shell-trash-badge" hidden>0</span>';
    const divider = document.createElement('span');
    divider.className = 'h-4 w-px bg-white/10';
    right.insertBefore(divider, right.firstChild);
    right.insertBefore(button, right.firstChild);
    if (window.lucide && typeof window.lucide.createIcons === 'function') window.lucide.createIcons();
  }
  function syncNavPills(href = location.href) {
    const url = new URL(href, location.href);
    const activeName = url.pathname.split('/').pop() || 'index.html';
    const settingsActive = activeName === 'settings.html' || (activeName === 'index.html' && url.searchParams.get('view') === 'settings');
    document.querySelectorAll('.topbar-master-deck .nav-pill-btn').forEach(item => {
      const itemHref = item.getAttribute('href') || '';
      let active = false;
      if (item.id === 'navPillSettings') active = settingsActive;
      else if (item.id === 'navPillDashboard') active = !settingsActive && activeName === 'index.html';
      else if (itemHref) {
        const target = new URL(itemHref, location.href);
        const targetName = target.pathname.split('/').pop() || 'index.html';
        active = targetName === activeName;
        if (targetName === 'index.html' && target.searchParams.get('view') === 'settings') active = settingsActive;
      }
      item.classList.toggle('pill-capsule-active', active);
      item.classList.toggle('pill-capsule-inactive', !active);
      if (item.matches('button')) item.setAttribute('aria-pressed', String(active));
    });
  }

  function readCurrentTheme() {
    try {
      if (window.StudioTheme && typeof window.StudioTheme.get === 'function') {
        return window.StudioTheme.get() === 'light' ? 'light' : 'dark';
      }
    } catch (e) {}
    const attrTheme = document.documentElement?.getAttribute?.('data-theme');
    if (attrTheme === 'light' || attrTheme === 'dark') return attrTheme;
    try {
      const stored = localStorage.getItem('studio_theme') || localStorage.getItem('canvas_theme') || localStorage.getItem('theme');
      if (stored === 'light' || stored === 'dark') return stored;
    } catch (e) {}
    return 'dark';
  }

  function syncTopbarThemeButton(theme) {
    const current = (theme === 'light' || theme === 'dark') ? theme : readCurrentTheme();
    const isDark = current === 'dark';
    const iconName = isDark ? 'moon' : 'sun';
    const ariaLabel = isDark
      ? '切换全局主题（当前暗色，点击切换为亮色）'
      : '切换全局主题（当前亮色，点击切换为暗色）';
    const title = isDark
      ? '当前暗色主题；点击切换为亮色'
      : '当前亮色主题；点击切换为暗色';
    let iconChanged = false;
    document.querySelectorAll('[data-gw-theme-toggle]').forEach(button => {
      button.dataset.gwTheme = current;
      button.classList.toggle('is-dark', isDark);
      button.classList.toggle('is-light', !isDark);
      button.setAttribute('aria-pressed', String(isDark));
      button.setAttribute('aria-label', ariaLabel);
      button.title = title;
      const inner = button.querySelector('.btn-hw-round-inner');
      if (inner && inner.dataset.gwThemeIcon !== iconName) {
        inner.dataset.gwThemeIcon = iconName;
        inner.innerHTML = `<i data-lucide="${iconName}" class="w-3.5 h-3.5"></i>`;
        iconChanged = true;
      }
    });
    if (iconChanged && window.lucide?.createIcons) {
      window.lucide.createIcons();
    }
  }

  function toggleTopbarTheme() {
    const current = readCurrentTheme();
    if (!window.StudioTheme || typeof window.StudioTheme.set !== 'function') {
      syncTopbarThemeButton(current);
      notifyComfy('主题切换失败：主题服务不可用，请刷新页面后重试', true);
      return false;
    }
    const next = current === 'dark' ? 'light' : 'dark';
    try {
      window.StudioTheme.set(next, true);
      syncTopbarThemeButton(next);
      return true;
    } catch (error) {
      syncTopbarThemeButton(current);
      notifyComfy(`主题切换失败：${error?.message || '无法写入本地存储，请检查浏览器存储权限'}`, true);
      return false;
    }
  }

  function bindTopbarThemeToggle() {
    syncTopbarThemeButton();
    if (window.__gwTopbarThemeBound) return;
    window.__gwTopbarThemeBound = true;
    document.addEventListener('click', event => {
      const button = event.target?.closest?.('#topbarThemeToggleBtn, [data-gw-theme-toggle]');
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      toggleTopbarTheme();
    });
    window.addEventListener('studio-theme-change', event => {
      syncTopbarThemeButton(event?.detail?.theme);
    });
    window.addEventListener('storage', event => {
      if (!event || ['studio_theme', 'canvas_theme', 'theme'].includes(event.key)) {
        syncTopbarThemeButton();
      }
    });
  }

  let comfyBusy = false;
  let comfyLastState = null;
  let comfyLastFailure = null;
  let comfyPollTimer = null;
  let comfyStateGeneration = 0;
  const activeComfyProbeReasons = new Set();

  function ensureComfyPolling() {
    if (activeComfyProbeReasons.size === 0) {
      if (comfyPollTimer) {
        clearInterval(comfyPollTimer);
        comfyPollTimer = null;
      }
      return;
    }
    if (!comfyPollTimer) {
      comfyPollTimer = setInterval(pollComfyState, 5000);
    }
  }

  function startComfyPolling(reason) {
    if (reason) activeComfyProbeReasons.add(reason);
    ensureComfyPolling();
  }

  function stopComfyPolling(reason) {
    if (reason) activeComfyProbeReasons.delete(reason);
    else activeComfyProbeReasons.clear();
    ensureComfyPolling();
  }

  function notifyComfy(message, isError) {
    if (window.showWorkbenchToast && !window.showWorkbenchToast.__gwDefault) { window.showWorkbenchToast(message, isError); return; }
    if (window.GWTopbarStatus?.announce && window.GWTopbarStatus.snapshot?.() !== null) {
      window.GWTopbarStatus.announce(message, {
        phase: 'done',
        tone: isError ? 'danger' : 'info',
        durationMs: 5000
      });
    }
  }
  function authReady() { return Boolean(window.GWAuthGate?.isAuthenticated()); }
  function renderComfyState(data) {
    comfyLastState = data;
    const online = data.status === 'online' && data.highlight === true;
    document.querySelectorAll('[data-gw-comfy-toggle]').forEach(toggle => {
      toggle.classList.toggle('active', online);
      toggle.setAttribute('aria-pressed', String(online));
      // 权限由点击反馈和服务端检查处理；不要用 disabled 吞掉交互。
      toggle.disabled = false;
      toggle.setAttribute('aria-busy', String(comfyBusy));
      toggle.dataset.gwComfyStatus = data.status || 'untested';
      let title = data.code === 'COMFY_START_FAILED'
        ? `${data.message || 'CF 启动失败'}；点击重试启动`
        : data.status === 'starting'
        ? 'CF 正在启动，点击取消启动'
        : data.status === 'unconfigured'
        ? 'CF 未配置服务地址，点击在设置中配置'
        : data.status === 'untested'
        ? 'CF 未检测；点击后台启动'
        : data.status === 'unknown'
        ? 'CF 状态未知'
        : online
        ? 'CF 运行中，点击关闭'
        : 'CF 未运行，点击后台启动';
      if (!authReady()) {
        title = data.status === 'untested'
          ? 'CF 未检测（请先登录后读取/控制 CF，点击头像打开认证中心）'
          : '请先登录后读取/控制 CF，点击头像打开认证中心';
      } else if (window.HardwareDeck?.authState?.principal?.role !== 'admin') {
        title = data.status === 'untested'
          ? 'CF 未检测（状态只读；启停仅限管理员）'
          : 'CF 状态只读；启停仅限管理员';
      }
      toggle.title = title;
      const label = toggle.previousElementSibling;
      if (label && label.textContent.trim() === 'CF') label.classList.add('gw-workflow-cf-label');
    });
  }
  async function readComfyState() {
    if (!authReady()) {
      const error = new Error('请先登录后读取 CF 状态'); error.status = 401; throw error;
    }
    const authRevision = window.GWAuthGate?.revision;
    const response = await fetch('/api/god_workflow/comfy-control', {credentials:'same-origin'});
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) window.GWAuthGate?.invalidate(401, authRevision, '/api/god_workflow/comfy-control');
    if (!response.ok) { const error = new Error(data.detail?.message || `CF 状态读取失败（HTTP ${response.status}）`); error.status = response.status; throw error; }
    return data;
  }
  async function pollComfyState() {
    if (comfyBusy || !authReady() || window.GWAuthGate?.paused?.has('/api/god_workflow/comfy-control')) {
      if (!authReady()) renderComfyState({status:'unknown', highlight:false});
      return;
    }
    comfyBusy = true;
    const gen = ++comfyStateGeneration;
    try {
      const data = await readComfyState();
      if (gen !== comfyStateGeneration) return;
      renderComfyState(data);
      const failure = data.code === 'COMFY_START_FAILED' ? `${data.code}:${data.exit_code}` : null;
      if (failure && failure !== comfyLastFailure) notifyComfy(data.message || 'CF 启动进程已退出，请检查本地启动环境', true);
      comfyLastFailure = failure;
      if (activeComfyProbeReasons.has('starting')) {
        if (data.status === 'online' || data.status === 'offline' || failure || data.status !== 'starting') {
          stopComfyPolling('starting');
        }
      }
    }
    catch (error) {
      if (gen !== comfyStateGeneration) return;
      renderComfyState({status:'unknown', highlight:false});
      document.querySelectorAll('[data-gw-comfy-toggle]').forEach(t => { t.title = `CF 状态未知：${error.message || '读取失败'}；点击重试控制`; });
      if (activeComfyProbeReasons.has('starting')) {
        stopComfyPolling('starting');
      }
    }
    finally {
      comfyBusy = false;
      document.querySelectorAll('[data-gw-comfy-toggle]').forEach(t => { t.disabled = false; t.setAttribute('aria-busy', 'false'); });
    }
  }
  async function comfyControl(toggle, requestedAction = null) {
    if (!authReady()) {
      if (!authReady()) { notifyComfy('请先登录后控制 CF', true); window.HardwareDeck?.openAccountModal?.(); }
      return;
    }
    if (window.HardwareDeck?.authState?.principal?.role !== 'admin') { notifyComfy('CF 启停仅限管理员', true); return; }
    if (comfyBusy) { notifyComfy('CF 正在读取状态或执行控制，请稍后重试', false); return; }
    window.GWAuthGate?.paused?.delete('/api/god_workflow/comfy-control');
    comfyBusy = true;
    comfyStateGeneration += 1;
    document.querySelectorAll('[data-gw-comfy-toggle]').forEach(t => { t.disabled = false; t.setAttribute('aria-busy', 'true'); });
    try {
      // 点击前重新读服务端，不能以按钮残留样式决定启动/停止。
      const current = await readComfyState();
      const action = requestedAction === 'start'
        ? (current.highlight || current.status === 'starting' ? null : 'start')
        : current.highlight || current.status === 'starting' ? 'stop' : 'start';
      if (!action) { renderComfyState(current); return; }
      if (action === 'start') comfyLastFailure = null;
      let confirmation_token;
      if (action === 'stop' && !current.managed) {
        if (!current.can_stop || !current.confirmation_token) throw new Error('CF 进程身份未知，拒绝关闭');
        if (!window.confirm('CF 由外部启动。确认关闭已识别的本机 CF 实例？这将中断该实例正在执行的任务。')) return;
        confirmation_token = current.confirmation_token;
      }
      const authRevision = window.GWAuthGate?.revision;
      const response = await fetch('/api/god_workflow/comfy-control', {method:'POST', credentials:'same-origin', headers:{'Content-Type':'application/json'}, body:JSON.stringify({action, confirmation_token})});
      const data = await response.json().catch(() => ({}));
      if (response.status === 401) window.GWAuthGate?.invalidate(401, authRevision, '/api/god_workflow/comfy-control');
      if (data.status) renderComfyState(data);
      if (data.code === 'COMFY_START_FAILED') comfyLastFailure = `${data.code}:${data.exit_code}`;
      if (!response.ok || !data.ok) throw new Error(data.detail?.message || data.message || data.code || 'CF 控制失败');
      notifyComfy(data.status === 'starting' ? 'CF 正在启动，就绪后开关会亮起；再次点击可取消启动' : action === 'stop' ? 'CF 已确认关闭' : 'CF 已确认运行', false);
      if (action === 'start' && data.status === 'starting') {
        startComfyPolling('starting');
      } else {
        stopComfyPolling('starting');
      }
    } catch (error) {
      notifyComfy(error.message || 'CF 控制失败', true);
      stopComfyPolling('starting');
    } finally {
      comfyBusy = false;
      await pollComfyState();
    }
  }
  function bindComfyControl() {
    document.querySelectorAll('[data-gw-comfy-toggle]').forEach(toggle => {
      if (toggle.dataset.gwBound) return; toggle.dataset.gwBound = '1';
      toggle.addEventListener('click', () => comfyControl(toggle));
    });
    // 进页与刷新不自动请求 /comfy-control，初始展示未检测
    renderComfyState(comfyLastState || {status:'untested', highlight:false});
    if (!window.__gwComfyAuthBound) {
      window.__gwComfyAuthBound = true;
      window.addEventListener('gw-auth-state', () => {
        bindComfyControl();
        renderComfyState(comfyLastState || {status:'untested', highlight:false});
      });
    }
  }
  if (!window.__gwComfyTaskEventsBound && typeof window !== 'undefined') {
    window.__gwComfyTaskEventsBound = true;
    window.addEventListener('gw-comfy-task-start', event => {
      const taskId = event?.detail?.taskId;
      startComfyPolling(`task:${taskId || 'default'}`);
      void pollComfyState();
    });
    window.addEventListener('gw-comfy-task-end', event => {
      const taskId = event?.detail?.taskId;
      stopComfyPolling(`task:${taskId || 'default'}`);
    });
  }
  // 工作流仅在用户明确点击“启动CF后继续”或发起/监控任务时按需交互，不进页自动探测。
  window.WorkbenchComfy = Object.freeze({
    getStatus: () => authReady() ? comfyLastState?.status || 'untested' : 'untested',
    start: () => comfyControl(null, 'start'),
    probe: () => pollComfyState(),
    beginTask: (taskId) => {
      startComfyPolling(`task:${taskId || 'default'}`);
      return pollComfyState();
    },
    endTask: (taskId) => {
      stopComfyPolling(`task:${taskId || 'default'}`);
    },
  });
  function loadWorkbenchShortcuts() {
    if (window.WorkbenchShortcuts?.bind) {
      window.WorkbenchShortcuts.bind();
      return;
    }
    if (document.querySelector('script[data-gw-shortcuts]')) return;
    const host = document.head || document.body;
    if (!host || !document.createElement) return;
    const script = document.createElement('script');
    script.src = '/static/js/modules/shortcuts.js';
    script.dataset.gwShortcuts = '1';
    script.onload = () => window.WorkbenchShortcuts?.bind?.();
    host.appendChild(script);
  }
  function loadWorkbenchOmnibar() {
    if (window.GWOmnibar?.init) {
      window.GWOmnibar.init();
      return;
    }
    const host = document.head || document.body;
    if (!host || !document.createElement) return;
    function appendOmnibarScript() {
      if (document.querySelector('script[data-gw-omnibar]')) return;
      const script = document.createElement('script');
      script.src = '/static/js/core/omnibar.js';
      script.async = false;
      script.dataset.gwOmnibar = '1';
      script.onload = () => window.GWOmnibar?.init?.();
      host.appendChild(script);
    }
    let stylesheet = document.querySelector('link[data-gw-omnibar-styles]');
    if (!stylesheet) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = '/static/css/components/omnibar.css';
      link.dataset.gwOmnibarStyles = '1';
      host.appendChild(link);
      stylesheet = document.querySelector('link[data-gw-omnibar-styles]');
    }
    if (stylesheet?.sheet) appendOmnibarScript();
    else if (stylesheet) {
      stylesheet.addEventListener('load', appendOmnibarScript, {once: true});
      stylesheet.addEventListener('error', appendOmnibarScript, {once: true});
    }
  }
  /* ============================ QIN-765 全站统一上下文总线 + 全局智能体抽屉 ============================ *
   * - 顶栏最左 `.launch-orb-btn`（仅匹配 title/aria-label 为「智能体核心总线 (Agent Core)」的顶栏按钮，
   *   排除页面内 `type=submit` / 表单内 / 「一键立项点火」等业务能量球）统一委托绑定；
   * - 全局 `F1` 拦截浏览器帮助页，`Alt+Backquote`（兼容中文输入法 `·` 物理键位）为笔记本免 Fn 备用键；
   * - `context-provider.js` 与 `global-agent-drawer.js` 沿用 loadWorkbenchOmnibar 模式懒加载，不改 HTML/CSS。
   * =============================================================================================== */
  function isTopbarAgentOrb(button) {
    if (!button || !button.matches?.('.launch-orb-btn')) return false;
    if (button.disabled || button.getAttribute('aria-disabled') === 'true') return false;
    if ((button.getAttribute('type') || '').toLowerCase() === 'submit') return false;
    if (button.closest?.('form')) return false;
    const label = `${button.getAttribute('title') || ''} ${button.getAttribute('aria-label') || ''}`;
    if (!/智能体核心总线|Agent Core/i.test(label)) return false;
    return Boolean(button.closest?.('.topbar-master-deck'));
  }
  function loadWorkbenchContextProvider() {
    if (window.GWContextProvider?.getSnapshot) return;
    const host = document.head || document.body;
    if (!host || !document.createElement) return;
    if (document.querySelector('script[data-gw-context-provider]')) return;
    const script = document.createElement('script');
    script.src = '/static/js/core/context-provider.js';
    script.async = false;
    script.dataset.gwContextProvider = '1';
    host.appendChild(script);
  }
  function runPendingGlobalAgentToggle() {
    const pending = window.__gwPendingGlobalAgentToggle;
    if (!pending || !window.GlobalAgentDrawer?.toggle) return;
    window.__gwPendingGlobalAgentToggle = null;
    window.GlobalAgentDrawer.toggle(pending);
  }
  function toggleGlobalAgentDrawer(options = {}) {
    if (window.GlobalAgentDrawer?.toggle) return window.GlobalAgentDrawer.toggle(options);
    window.__gwPendingGlobalAgentToggle = options;
    loadGlobalAgentDrawer();
    return null;
  }
  function loadFloatingDismissal(onReady) {
    if (window.FloatingDismissal?.register) {
      if (typeof onReady === 'function') onReady();
      return;
    }
    const host = document.head || document.body;
    if (!host || !document.createElement) return;
    const existing = document.querySelector('script[data-gw-floating-dismissal]');
    if (existing) {
      if (typeof onReady !== 'function') return;
      if (window.FloatingDismissal?.register) onReady();
      else existing.addEventListener('load', onReady, {once: true});
      return;
    }
    const script = document.createElement('script');
    script.src = '/static/js/core/floating-dismissal.js';
    script.async = false;
    script.dataset.gwFloatingDismissal = '1';
    if (typeof onReady === 'function') {
      script.addEventListener('load', onReady, {once: true});
      script.addEventListener('error', onReady, {once: true});
    }
    host.appendChild(script);
  }
  function appendGlobalAgentDrawerScript() {
    if (window.GlobalAgentDrawer?.toggle) {
      runPendingGlobalAgentToggle();
      return;
    }
    const host = document.head || document.body;
    if (!host || !document.createElement) return;
    if (document.querySelector('script[data-gw-global-agent-drawer]')) return;
    const script = document.createElement('script');
    script.src = '/static/js/modules/global-agent-drawer.js';
    script.async = false;
    script.dataset.gwGlobalAgentDrawer = '1';
    script.onload = () => {
      runPendingGlobalAgentToggle();
    };
    host.appendChild(script);
  }
  /* ============================ QIN-814 启动使用公告与赞助支持弹窗 ============================ *
   * - 独立组件样式 web/css/components/startup-notice.css 与核心脚本 web/js/core/startup-notice.js *
   *   按需挂载，不改动 HTML 模板与 workspace-pages.css；                                            *
   * - 严格遵守顶层主工作台 + 已认证 + 避让 embed/share/iframe/webdriver/bootstrapping/其他模态；  *
   * - gw-auth-state 监听严禁使用无条件 { once: true }，仅在进入 settled 终态后统一解绑。           *
   * =============================================================================================== */
  let startupNoticeShellState = 'idle'; // 'idle' | 'waiting_auth' | 'awaiting_bootstrap' | 'loading' | 'settled'
  let startupNoticeAuthBound = false;
  let startupNoticeTrustedBound = false;
  let startupNoticeBootstrapWatched = false;
  let startupNoticeLastUnauthorizedRevision = null;
  let pendingStartupNoticeOpen = null;
  const startupNoticeReadyCallbacks = [];

  function startupNoticeQueryParam(name) {
    try {
      if (typeof location === 'undefined' || typeof location.search !== 'string') return '';
      if (typeof URLSearchParams !== 'function') return '';
      return String(new URLSearchParams(location.search).get(name) || '').trim().toLowerCase();
    } catch (_) {
      return '';
    }
  }

  function startupNoticeTruthy(value) {
    return value === '1' || value === 'true' || value === 'yes';
  }

  function startupNoticeStaticSuppressed() {
    try {
      if (window.top && window.self && window.self !== window.top) return true;
    } catch (_) {
      return true;
    }
    if (startupNoticeTruthy(startupNoticeQueryParam('embed')) || startupNoticeTruthy(startupNoticeQueryParam('embedded'))) {
      return true;
    }
    try {
      const pathname = String((typeof location !== 'undefined' && location.pathname) || '').toLowerCase();
      if (
        pathname.includes('/embeds/') ||
        pathname.includes('/share/') ||
        pathname.endsWith('/asset-share.html') ||
        pathname === 'asset-share.html'
      ) {
        return true;
      }
    } catch (_) {}
    try {
      if (document?.body?.classList?.contains?.('share-page')) return true;
    } catch (_) {}
    try {
      if (typeof navigator !== 'undefined' && navigator?.webdriver === true) {
        if (!startupNoticeTruthy(startupNoticeQueryParam('show_startup_notice'))) return true;
      }
    } catch (_) {}
    return false;
  }

  function hasBlockingStartupModal() {
    try {
      const accountModal = document?.getElementById?.('accountModal');
      if (accountModal?.classList?.contains?.('open')) return true;
      if (document?.getElementById?.('localRecoveryCodes')) return true;
      if (window.FloatingDismissal?.hasOpen?.()) return true;
    } catch (_) {}
    return false;
  }

  function flushStartupNoticeCallbacks() {
    while (startupNoticeReadyCallbacks.length) {
      const cb = startupNoticeReadyCallbacks.shift();
      if (typeof cb === 'function') {
        try { cb(); } catch (_) {}
      }
    }
    runPendingStartupNoticeOpen();
  }

  function runPendingStartupNoticeOpen() {
    const pending = pendingStartupNoticeOpen;
    if (!pending || !window.GWStartupNotice?.open) return;
    pendingStartupNoticeOpen = null;
    try {
      void window.GWStartupNotice.open(pending);
    } catch (_) {}
  }

  function ensureStartupNoticeStyles(onReady) {
    if (typeof document === 'undefined' || !document.createElement) {
      if (typeof onReady === 'function') onReady();
      return;
    }
    const host = document.head || document.body;
    if (!host || typeof host.appendChild !== 'function') {
      if (typeof onReady === 'function') onReady();
      return;
    }
    let stylesheet = document.querySelector?.('link[data-gw-startup-notice-styles]') || null;
    if (!stylesheet) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = '/static/css/components/startup-notice.css';
      if (link.dataset) link.dataset.gwStartupNoticeStyles = '1';
      else if (typeof link.setAttribute === 'function') link.setAttribute('data-gw-startup-notice-styles', '1');
      host.appendChild(link);
      stylesheet = document.querySelector?.('link[data-gw-startup-notice-styles]') || link;
    }
    if (typeof onReady !== 'function') return;
    if (!stylesheet || stylesheet.sheet || typeof stylesheet.addEventListener !== 'function') {
      onReady();
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      onReady();
    };
    stylesheet.addEventListener('load', finish, {once: true});
    stylesheet.addEventListener('error', finish, {once: true});
  }

  function appendStartupNoticeScript() {
    if (window.GWStartupNotice?.open) {
      flushStartupNoticeCallbacks();
      return;
    }
    if (typeof document === 'undefined' || !document.createElement) return;
    const host = document.head || document.body;
    if (!host || typeof host.appendChild !== 'function') return;
    const existing = document.querySelector?.('script[data-gw-startup-notice]') || null;
    if (existing) {
      if (typeof existing.addEventListener === 'function') {
        existing.addEventListener('load', flushStartupNoticeCallbacks, {once: true});
        existing.addEventListener('error', flushStartupNoticeCallbacks, {once: true});
      }
      return;
    }
    const script = document.createElement('script');
    script.src = '/static/js/core/startup-notice.js';
    script.async = false;
    if (script.dataset) script.dataset.gwStartupNotice = '1';
    else if (typeof script.setAttribute === 'function') script.setAttribute('data-gw-startup-notice', '1');
    script.onload = () => flushStartupNoticeCallbacks();
    script.onerror = () => flushStartupNoticeCallbacks();
    host.appendChild(script);
  }

  function loadStartupNotice(onReady) {
    if (typeof onReady === 'function') {
      startupNoticeReadyCallbacks.push(onReady);
    }
    if (window.GWStartupNotice?.open) {
      ensureStartupNoticeStyles();
      flushStartupNoticeCallbacks();
      return;
    }
    ensureStartupNoticeStyles(() => {
      if (window.FloatingDismissal?.register) {
        appendStartupNoticeScript();
      } else if (typeof document !== 'undefined' && document.createElement && (document.head || document.body)) {
        loadFloatingDismissal(appendStartupNoticeScript);
      } else {
        appendStartupNoticeScript();
      }
    });
  }

  function openStartupNotice(options = {}) {
    if (window.GWStartupNotice?.open) {
      ensureStartupNoticeStyles();
      return window.GWStartupNotice.open(options);
    }
    pendingStartupNoticeOpen = options;
    loadStartupNotice();
    return null;
  }

  function onStartupNoticeAuthState() {
    evaluateStartupNoticeSchedule();
  }

  function onStartupNoticeTrustedLocal() {
    if (window.GWTrustedLocal?.state === 'bootstrapping') return;
    if (startupNoticeShellState === 'awaiting_bootstrap') {
      startupNoticeShellState = 'idle';
      evaluateStartupNoticeSchedule();
    }
  }

  function bindStartupNoticeAuthListener() {
    if (startupNoticeAuthBound || typeof window.addEventListener !== 'function') return;
    startupNoticeAuthBound = true;
    window.addEventListener('gw-auth-state', onStartupNoticeAuthState);
  }

  function teardownStartupNoticeListeners() {
    if (startupNoticeAuthBound && typeof window.removeEventListener === 'function') {
      startupNoticeAuthBound = false;
      window.removeEventListener('gw-auth-state', onStartupNoticeAuthState);
    }
    if (startupNoticeTrustedBound && typeof window.removeEventListener === 'function') {
      startupNoticeTrustedBound = false;
      window.removeEventListener('gw-trusted-local', onStartupNoticeTrustedLocal);
    }
  }

  function watchTrustedLocalBootstrap() {
    if (startupNoticeBootstrapWatched) return;
    startupNoticeBootstrapWatched = true;
    if (!startupNoticeTrustedBound && typeof window.addEventListener === 'function') {
      startupNoticeTrustedBound = true;
      window.addEventListener('gw-trusted-local', onStartupNoticeTrustedLocal);
    }
    const ready = window.GWTrustedLocal?.ready;
    if (ready && typeof ready.then === 'function') {
      Promise.resolve(ready).then(() => {
        if (startupNoticeShellState === 'awaiting_bootstrap' && window.GWTrustedLocal?.state !== 'bootstrapping') {
          startupNoticeShellState = 'idle';
          evaluateStartupNoticeSchedule();
        }
      }).catch(() => {
        if (startupNoticeShellState === 'awaiting_bootstrap') {
          startupNoticeShellState = 'idle';
          evaluateStartupNoticeSchedule();
        }
      });
    }
  }

  function evaluateStartupNoticeSchedule() {
    if (startupNoticeShellState === 'settled' || startupNoticeShellState === 'loading') return;
    if (startupNoticeStaticSuppressed()) {
      startupNoticeShellState = 'settled';
      teardownStartupNoticeListeners();
      return;
    }
    if (!authReady()) {
      startupNoticeLastUnauthorizedRevision = null;
      startupNoticeShellState = 'waiting_auth';
      bindStartupNoticeAuthListener();
      return;
    }
    const currentAuthRev = window.GWAuthGate ? window.GWAuthGate.revision : undefined;
    if (startupNoticeLastUnauthorizedRevision !== null && currentAuthRev === startupNoticeLastUnauthorizedRevision) {
      return;
    }
    if (window.GWTrustedLocal?.state === 'bootstrapping') {
      startupNoticeShellState = 'awaiting_bootstrap';
      bindStartupNoticeAuthListener();
      watchTrustedLocalBootstrap();
      return;
    }
    if (hasBlockingStartupModal()) {
      startupNoticeShellState = 'settled';
      teardownStartupNoticeListeners();
      return;
    }

    startupNoticeShellState = 'loading';
    Promise.resolve().then(() => {
      if (startupNoticeShellState !== 'loading') return;
      loadStartupNotice(() => {
        if (startupNoticeShellState !== 'loading') return;
        const api = window.GWStartupNotice;
        if (!api || typeof api.maybeAutoOpen !== 'function') {
          startupNoticeShellState = 'settled';
          teardownStartupNoticeListeners();
          return;
        }
        Promise.resolve(api.maybeAutoOpen({ source: 'shell' })).then(result => {
          if (result && result.outcome === 'unauthorized') {
            startupNoticeLastUnauthorizedRevision = authReady()
              ? (window.GWAuthGate ? window.GWAuthGate.revision : 0)
              : null;
            startupNoticeShellState = 'waiting_auth';
            bindStartupNoticeAuthListener();
            return;
          }
          startupNoticeShellState = 'settled';
          teardownStartupNoticeListeners();
        }).catch(() => {
          startupNoticeShellState = 'settled';
          teardownStartupNoticeListeners();
        });
      });
    });
  }

  function scheduleStartupNotice() {
    evaluateStartupNoticeSchedule();
  }

  function loadGlobalAgentDrawer() {
    loadWorkbenchContextProvider();
    if (window.GlobalAgentDrawer?.toggle) {
      runPendingGlobalAgentToggle();
      return;
    }
    // assets.html 等页面未预载 floating-dismissal.js；抽屉依赖浮层栈（Esc/外部点击/还焦），
    // 先确保浮层栈脚本就绪再挂载抽屉脚本，避免无浮层栈时抽屉无法按 GW-UI-FW-01 关闭。
    if (window.FloatingDismissal?.register) appendGlobalAgentDrawerScript();
    else loadFloatingDismissal(appendGlobalAgentDrawerScript);
  }
  function findEmbeddedAgentFrameBySource(source) {
    if (!source) return null;
    const frames = document.querySelectorAll?.('iframe#assetVaultFrame, iframe[data-gw-global-agent-frame]') || [];
    for (const frame of frames) {
      try {
        if (frame.contentWindow === source) return frame;
      } catch (_) {}
    }
    return null;
  }
  function embeddedFrameActiveElement(frame) {
    try {
      const doc = frame.contentDocument;
      const active = doc?.activeElement;
      if (active && active !== doc.body && typeof active.focus === 'function') return active;
    } catch (_) {}
    return frame;
  }
  function postEmbeddedFrameState(frame, open) {
    try {
      const target = frame?.contentWindow;
      if (!target || typeof target.postMessage !== 'function') return;
      target.postMessage({ type: 'gw:global-agent-state', open: Boolean(open) }, window.location.origin);
    } catch (_) {}
  }
  function handleEmbeddedAgentMessage(event) {
    // QIN-765 R1：同源内嵌工作区（资产库 iframe）键盘/指针桥接消息。
    // 必须同时校验 origin 与 source，拒绝其他同源窗口伪造抽屉开关指令。
    try {
      if (!event || event.origin !== window.location.origin) return;
    } catch (_) {
      return;
    }
    const data = event.data;
    if (!data || typeof data.type !== 'string') return;
    const frame = findEmbeddedAgentFrameBySource(event.source);
    if (!frame) return;
    if (data.type === 'gw:global-agent-key') {
      if (data.action === 'close') {
        if (window.GlobalAgentDrawer?.isOpen?.()) window.GlobalAgentDrawer.close();
        return;
      }
      if (data.action === 'toggle') {
        const trigger = embeddedFrameActiveElement(frame);
        toggleGlobalAgentDrawer({
          trigger,
          source: data.key === 'Alt+Backquote' ? 'iframe-keyboard-alt-backquote' : 'iframe-keyboard-f1',
        });
      }
      return;
    }
    if (data.type === 'gw:global-agent-outside-pointer') {
      if (window.GlobalAgentDrawer?.isOpen?.()) window.GlobalAgentDrawer.close();
      return;
    }
    if (data.type === 'gw:global-agent-state-request') {
      postEmbeddedFrameState(frame, Boolean(window.GlobalAgentDrawer?.isOpen?.()));
    }
  }
  function bindGlobalAgentSurface() {
    if (window.__gwGlobalAgentShellBound) return;
    window.__gwGlobalAgentShellBound = true;
    window.addEventListener('message', handleEmbeddedAgentMessage);
    document.addEventListener('click', event => {
      const orb = event.target?.closest?.('.topbar-master-deck .launch-orb-btn');
      if (!orb || !isTopbarAgentOrb(orb)) return;
      event.preventDefault();
      event.stopPropagation();
      toggleGlobalAgentDrawer({ trigger: orb, source: 'orb' });
    }, true);
    document.addEventListener('keydown', event => {
      if (event.defaultPrevented) return;
      const isF1 = event.key === 'F1' && !event.ctrlKey && !event.metaKey && !event.altKey;
      const isAltBackquote = Boolean(event.altKey) && !event.ctrlKey && !event.metaKey && !event.isComposing && event.code === 'Backquote';
      if (!isF1 && !isAltBackquote) return;
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
      const active = document.activeElement;
      const trigger = active && active !== document.body && typeof active.focus === 'function' ? active : null;
      toggleGlobalAgentDrawer({ trigger, source: isF1 ? 'keyboard-f1' : 'keyboard-alt-backquote' });
    }, true);
  }
  /* ============================ QIN-612 / QIN-820 全站顶栏操作/提示信息栏 ============================ *
   * 单一写入入口 GWTopbarStatus：各页不再各自维护中条文案。
   * - 状态机（代际 / TTL / 4 种 tone / 内联动作按钮 / 悬停聚焦暂停 / phase:idle）为纯逻辑，注入宿主即可测；
   * - DOM 绑定（固定居中槽位、ResizeObserver + fonts.ready + rAF 能力守卫、超长滚动、同源 postMessage 桥接）集中在 bindTopbarStatus；
   * - 不落盘、不跨页、不改任何业务写协议。
   * ========================================================================================== */
  const GW_TOPBAR_MIN_WIDTH = 258; // QIN-612 AC4：改前 assets 中条（含左右箭头）实测 257.578125px，向上取整，不得改窄
  const GW_TOPBAR_STABLE_MAX_WIDTH = 460; // QIN-820 AC3：宽屏固定居中槽稳定宽度上限，不再随单条提示伸缩
  const GW_TOPBAR_PROJECT_ARROW_PX = 40; // 切项目箭头列：32px 按钮 + 8px 间距
  const GW_TOPBAR_MIN_STATUS_WIDTH = 96; // 状态文案最小可视宽：低于此值先收起页名，禁止把文案挤成 0 宽
  const GW_TOPBAR_TTL = 4000;      // 完成/普通提示默认 4s 回空闲
  const GW_TOPBAR_TEXT_FADE_MS = 150;
  const GW_TOPBAR_BASE_HEIGHT_PX = 42;      // AC2：全站 9 页主屏统一高度 42px
  const GW_TOPBAR_TONES = new Set(['info', 'success', 'warning', 'danger']);
  // QIN-612 AC6/AC8：全站统一的状态文案分类规则，供各业务调用方复用。
  // 转后台且不再由前台轮询收尾的提示维持 done（4s 后回空闲），避免永驻顶栏。
  const GW_TOPBAR_DETACHED_NOTICE_RE = /^(?:已转入后台|已开始缓存|AI 智能分类已启动)|可稍后刷新查看|可前往任务中心查看|请稍后再切换/;
  const GW_TOPBAR_PROGRESS_RE = /^(?:加载中|读取中|初始化中|准备中)(?:\.{3}|…)?$|正在|等待扫描|等待.+通过|正在写入索引|排队中|执行中|后台生成中|仍在审核中/;
  const GW_TOPBAR_DANGER_RE = /删除|移出|回收站|清除索引|清空|解除|已删|失败|错误|冲突|无权|权限不足|只读|暂不可用|未通过/;

  function normalizeTopbarTone(rawTone) {
    return GW_TOPBAR_TONES.has(rawTone) ? rawTone : '';
  }

  function normalizeTopbarAction(rawAction) {
    if (!rawAction || typeof rawAction !== 'object') return null;
    const label = String(rawAction.label == null ? '' : rawAction.label).trim();
    if (!label || typeof rawAction.onClick !== 'function') return null;
    return {label, onClick: rawAction.onClick};
  }

  function classifyTopbarStatus(message, options = {}) {
    const text = String(message == null ? '' : message).trim();
    const idleText = (typeof options.idleText === 'string' && options.idleText)
      ? options.idleText
      : (topbarEngine ? topbarEngine.snapshot().idleText : '准备就绪');
    let phase = (options.phase === 'progress' || options.phase === 'done' || options.phase === 'idle')
      ? options.phase
      : '';
    if (!phase) {
      if (!text || text === idleText || text === '准备就绪') {
        phase = 'idle';
      } else if (GW_TOPBAR_DETACHED_NOTICE_RE.test(text)) {
        phase = 'done';
      } else if (GW_TOPBAR_PROGRESS_RE.test(text)) {
        phase = 'progress';
      } else {
        phase = 'done';
      }
    }
    const explicitTone = normalizeTopbarTone(options.tone);
    const tone = explicitTone
      || (phase === 'progress' ? 'info' : (GW_TOPBAR_DANGER_RE.test(text) ? 'danger' : 'info'));
    return {phase, tone};
  }

  function createTopbarStatusEngine(host) {
    const timers = host.timers || {
      setTimeout: (fn, ms) => (host.setTimeout || setTimeout)(fn, ms),
      clearTimeout: id => (host.clearTimeout || clearTimeout)(id)
    };
    const getNow = () => (typeof host.now === 'function' ? host.now() : Date.now());
    let generation = 0;          // 单调代际，新消息 +1
    let phase = 'idle';          // idle | progress | done
    let tone = 'info';           // info | success | warning | danger
    let idleText = '准备就绪';
    let text = idleText;         // 空闲态默认即为 idleText，未 configure 也不空白（AC1）
    let idleTimer = null;
    let idleDueAt = 0;
    let paused = false;
    let pausedRemainingMs = null;
    let currentDurationMs = GW_TOPBAR_TTL;
    let action = null;           // { label, onClick } | null
    let scrolling = false;
    let scrollEndAt = 0;
    const collapseState = 'expanded'; // QIN-820 AC3：取消 15s 自动收起，恒定常驻展开
    const textVisible = true;

    function isReducedMotion() {
      if (typeof host.prefersReducedMotion === 'function') return Boolean(host.prefersReducedMotion());
      if (typeof host.prefersReducedMotion === 'boolean') return host.prefersReducedMotion;
      if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
        return Boolean(window.matchMedia('(prefers-reduced-motion: reduce)')?.matches);
      }
      return false;
    }
    function cancelIdleTimer() {
      if (idleTimer !== null) { timers.clearTimeout(idleTimer); idleTimer = null; }
      idleDueAt = 0;
    }
    function scheduleBackToIdle(token, delayMs) {
      cancelIdleTimer();
      const waitMs = Math.max(0, Number.isFinite(delayMs) ? delayMs : currentDurationMs);
      if (paused) {
        pausedRemainingMs = waitMs;
        return;
      }
      pausedRemainingMs = null;
      idleDueAt = getNow() + waitMs;
      idleTimer = timers.setTimeout(() => {
        idleTimer = null;
        idleDueAt = 0;
        if (token !== generation || phase !== 'done') return; // 乱序：只采用最新代际
        if (paused) {
          pausedRemainingMs = 0;
          return;
        }
        const scrollDelay = scrolling ? Math.max(0, scrollEndAt - getNow()) : 0;
        if (scrollDelay > 0) {
          scheduleBackToIdle(token, scrollDelay);
        } else {
          toIdle();
        }
      }, waitMs);
    }
    function toIdle() {
      cancelIdleTimer();
      pausedRemainingMs = null;
      generation += 1;
      phase = 'idle';
      tone = 'info';
      text = idleText;
      action = null;
      scrolling = false;
      scrollEndAt = 0;
      currentDurationMs = GW_TOPBAR_TTL;
      host.render && host.render(snapshot());
    }
    function snapshot() {
      return {
        generation, phase, tone, text, idleText, scrolling,
        scrollEndAt, ttl: GW_TOPBAR_TTL, durationMs: currentDurationMs,
        minWidth: GW_TOPBAR_MIN_WIDTH,
        collapseState, textVisible, reducedMotion: isReducedMotion(),
        baseHeightPx: GW_TOPBAR_BASE_HEIGHT_PX,
        paused,
        action: action ? {label: action.label, onClick: action.onClick} : null
      };
    }
    function configure(options = {}) {
      if (typeof options.idleText === 'string' && options.idleText.length) idleText = options.idleText;
      if (phase === 'idle') text = idleText;
      host.render && host.render(snapshot());
      return snapshot();
    }
    function announce(message, options = {}) {
      const priority = options?.priority === 'low' ? 'low' : 'normal';
      // 顶栏已挂载且当前处于未结束高保护态（danger 或带内联动作按钮）时，
      // 低优先级瞬态回显（如快捷键提示）保留当前态并返回非空当前 generation 哨兵，绝不返回 null 触发局部降级双弹。
      if (priority === 'low' && options?.phase !== 'idle' && phase === 'done' && (tone === 'danger' || Boolean(action))) {
        return generation;
      }
      cancelIdleTimer();
      pausedRemainingMs = null;
      generation += 1;
      const rawText = String(message == null ? '' : message);
      const token = generation;
      if (options.phase === 'idle') {
        phase = 'idle';
        tone = 'info';
        text = rawText.trim() ? rawText : idleText;
        action = null;
        scrolling = false;
        scrollEndAt = 0;
        currentDurationMs = GW_TOPBAR_TTL;
        paused = false;
        host.render && host.render(snapshot());
        return token;
      }
      const nextTone = normalizeTopbarTone(options.tone) || 'info';
      const nextPhase = options.phase === 'progress' ? 'progress' : 'done';
      const parsedDuration = Number(options.durationMs);
      currentDurationMs = (Number.isFinite(parsedDuration) && parsedDuration > 0) ? parsedDuration : GW_TOPBAR_TTL;
      phase = nextPhase;
      tone = nextTone;
      text = rawText;
      action = normalizeTopbarAction(options.action);
      scrolling = Boolean(options.scrolling);
      scrollEndAt = scrolling ? Number(options.scrollEndAt || 0) : 0;
      host.render && host.render(snapshot());
      // 进行中提示挂到结束，不自动回空闲；完成/普通提示按 durationMs 回空闲（滚动则等滚完）。
      if (phase === 'done') scheduleBackToIdle(token, currentDurationMs);
      return token;
    }
    function settle(token, message, options = {}) {
      if (token !== generation) return false; // 被替换的进行中操作，结束文案丢弃
      return announce(message, options);
    }
    function setPaused(nextPaused) {
      const flag = Boolean(nextPaused);
      if (flag === paused) return;
      paused = flag;
      if (phase !== 'done') return;
      if (paused) {
        if (idleTimer !== null) {
          const remaining = Math.max(0, idleDueAt - getNow());
          cancelIdleTimer();
          pausedRemainingMs = remaining;
        }
      } else if (pausedRemainingMs !== null) {
        const resumeMs = Math.max(pausedRemainingMs, scrolling ? Math.max(0, scrollEndAt - getNow()) : 0);
        pausedRemainingMs = null;
        scheduleBackToIdle(generation, resumeMs);
      }
    }
    function triggerAction() {
      if (!action || typeof action.onClick !== 'function') return false;
      const clickedGen = generation;
      const handler = action.onClick;
      try {
        handler();
      } finally {
        if (generation === clickedGen) clear();
      }
      return true;
    }
    function notifyScrolling(isScrolling, durationMs) {
      // 渲染层测得超长后回调：只是更新滚动标记与结束时刻，
      // 真正的「等滚完再回空闲」由 scheduleBackToIdle 在到期时读取这两个值完成。
      scrolling = Boolean(isScrolling);
      scrollEndAt = scrolling ? getNow() + Math.max(0, Number(durationMs) || 0) : 0;
    }
    function clear() {
      cancelIdleTimer();
      paused = false;
      pausedRemainingMs = null;
      generation += 1;
      phase = 'idle';
      tone = 'info';
      text = idleText;
      action = null;
      scrolling = false;
      scrollEndAt = 0;
      currentDurationMs = GW_TOPBAR_TTL;
      host.render && host.render(snapshot());
    }
    return Object.freeze({
      configure, announce, settle, clear, notifyScrolling, setPaused, triggerAction, snapshot
    });
  }

  let topbarEngine = null;
  let topbarBarNodes = [];
  let topbarResizeObserver = null;
  let topbarMeasureRafId = null;
  let topbarInteractionCleanup = [];

  function topbarCancelPendingMeasure() {
    if (topbarMeasureRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(topbarMeasureRafId);
    }
    topbarMeasureRafId = null;
  }

  function topbarScheduleMeasure() {
    if (typeof requestAnimationFrame === 'function') {
      if (topbarMeasureRafId !== null) return;
      topbarMeasureRafId = requestAnimationFrame(() => {
        topbarMeasureRafId = null;
        topbarApplyWidths();
        if (topbarEngine) topbarRender(topbarEngine.snapshot());
      });
    } else {
      topbarApplyWidths();
      if (topbarEngine) topbarRender(topbarEngine.snapshot());
    }
  }

  function topbarCleanupObservers() {
    topbarCancelPendingMeasure();
    if (topbarResizeObserver && typeof topbarResizeObserver.disconnect === 'function') {
      try { topbarResizeObserver.disconnect(); } catch (_) {}
    }
    topbarResizeObserver = null;
    while (topbarInteractionCleanup.length) {
      const fn = topbarInteractionCleanup.pop();
      try { fn(); } catch (_) {}
    }
  }

  function topbarStatusNodes(doc = document) {
    const nodes = [...doc.querySelectorAll('[data-gw-topbar-status]')];
    return nodes;
  }
  function topbarClusters(doc = document) {
    // 以中条 slot 的父 flex 为基准取左右簇，兼容各页上层容器类不同的情况。
    const slot = doc.querySelector('.gw-topbar-msg-slot');
    const upper = slot?.parentElement || doc.querySelector('.topbar-master-deck .master-deck-upper');
    if (!upper || !upper.children) return {left: null, right: null};
    const cols = [...upper.children].filter(node => node.nodeType === 1);
    const slotIdx = cols.indexOf(slot);
    return {
      left: slotIdx > 0 ? cols[slotIdx - 1] : cols[0] || null,
      right: slotIdx >= 0 && slotIdx < cols.length - 1 ? cols[slotIdx + 1] : null
    };
  }
  function topbarMeasureWidths(bar, doc = document) {
    if (!bar || !bar.getBoundingClientRect) return {available: 0, wide: false};
    const rect = bar.getBoundingClientRect();
    const {left: leftCluster, right: rightCluster} = topbarClusters(doc);
    const left = leftCluster?.getBoundingClientRect?.();
    const right = rightCluster?.getBoundingClientRect?.();
    const header = bar.closest?.('.topbar-master-deck') || doc.querySelector('.topbar-master-deck');
    const slot = bar.closest?.('.gw-topbar-msg-slot');
    const headerRect = header?.getBoundingClientRect?.();
    const slotRect = slot?.getBoundingClientRect?.();
    const safeLeft = headerRect ? headerRect.left + 1 : 0;
    const safeRight = headerRect ? headerRect.right - 1 : (window.innerWidth || 0);
    const edgePad = 4;
    const gapLeft = Math.max(left ? left.right : safeLeft, safeLeft);
    const leftInset = slotRect ? Math.max(0, Math.floor(slotRect.left - gapLeft)) : 0;
    const slotLeft = gapLeft + edgePad;
    const rightWidth = right ? right.width : 0;
    const rightSameRow = Boolean(
      right && (!left || (right.top < left.bottom && right.bottom > left.top))
    );
    const rightStartsInside = Boolean(
      rightWidth > 0 && rightSameRow && right.left < safeRight - 4
    );
    const rightFits = rightStartsInside;
    const gapRight = rightStartsInside ? Math.min(right.left, safeRight) : safeRight;
    const available = Math.max(0, Math.floor(gapRight - slotLeft - edgePad));
    const headerWidth = headerRect ? headerRect.width : (window.innerWidth || 0);
    const headerCenter = headerRect ? (headerRect.left + headerRect.width / 2) : (headerWidth / 2);
    const symLeftEdge = left ? (left.right + 8) : (safeLeft + 8);
    const symRightEdge = rightStartsInside ? Math.min(right.left - 8, safeRight - 4) : (safeRight - 4);
    const symAvailable = Math.max(0, Math.floor(Math.min(headerCenter - symLeftEdge, symRightEdge - headerCenter) * 2));
    const isProject = topbarIsProjectSlot(slot);
    const minNeededForCenter = isProject
      ? (GW_TOPBAR_MIN_WIDTH + GW_TOPBAR_PROJECT_ARROW_PX * 2)
      : GW_TOPBAR_MIN_WIDTH;
    const centered = headerWidth > 900 && symAvailable >= minNeededForCenter;
    const clusterRightLimit = rightStartsInside ? (right.left - 8) : (safeRight - 4);
    return {
      available, wide: available >= GW_TOPBAR_MIN_WIDTH, rect, gapLeft, gapRight,
      headerRect, headerWidth, leftInset, rightFits, symAvailable, centered,
      headerCenter, symLeftEdge, clusterRightLimit
    };
  }
  function topbarIsProjectSlot(slot) {
    return Boolean(slot && typeof slot.hasAttribute === 'function' && slot.hasAttribute('data-gw-topbar-project-slot'));
  }
  function topbarResetSlotLayout(slot, bar) {
    slot.style.left = '';
    slot.style.top = '';
    slot.style.transform = '';
    slot.style.gridTemplateColumns = '';
    slot.style.removeProperty?.('--gw-topbar-sym');
    if (!bar) return;
    bar.style.width = '';
    bar.style.minWidth = '';
    bar.style.maxWidth = '';
  }
  function topbarApplyWidths() {
    for (const node of topbarBarNodes) {
      const slot = node.closest?.('.gw-topbar-msg-slot') || node.parentElement?.parentElement;
      const bar = node.closest?.('.gw-topbar-msg-bar') || node.parentElement;
      if (!slot || !bar) continue;
      const header = bar.closest?.('.topbar-master-deck');
      header?.classList.remove('is-topbar-starved');
      slot.classList?.remove('is-centered', 'is-narrow');
      bar.classList?.remove('is-narrow');
      if (slot.parentElement?.classList?.contains('gw-topbar-wrap-project')
          && window.matchMedia?.('(max-width: 900px)').matches) {
        topbarResetSlotLayout(slot, bar);
        slot.style.width = '';
        slot.style.maxWidth = '';
        continue;
      }
      // 先临时清零 slot 宽度，以无中条干扰的纯净左右簇边界测量真实净空。
      slot.style.maxWidth = '0px';
      slot.style.width = '0px';
      let measure = topbarMeasureWidths(bar);
      const needsYield = Boolean(
        header && (
          measure.available < GW_TOPBAR_MIN_STATUS_WIDTH
          || (measure.headerWidth > 900 && !measure.centered)
        )
      );
      if (needsYield) {
        header.classList.add('is-topbar-starved');
        measure = topbarMeasureWidths(bar);
      }
      topbarResetSlotLayout(slot, bar);
      if (measure.centered) {
        const isProject = topbarIsProjectSlot(slot);
        const arrowAllowance = isProject ? (GW_TOPBAR_PROJECT_ARROW_PX * 2) : 0;
        const stableBarWidth = Math.max(
          GW_TOPBAR_MIN_WIDTH,
          Math.min(GW_TOPBAR_STABLE_MAX_WIDTH, measure.symAvailable - arrowAllowance)
        );
        const stableSlotWidth = stableBarWidth + arrowAllowance;
        slot.classList?.add('is-centered');
        slot.style.width = `${stableSlotWidth}px`;
        slot.style.maxWidth = `${measure.symAvailable}px`;
        slot.style.setProperty?.('--gw-topbar-sym', `${measure.symAvailable}px`);
        bar.style.width = `${stableBarWidth}px`;
        bar.style.minWidth = `${GW_TOPBAR_MIN_WIDTH}px`;
        bar.style.maxWidth = `${stableBarWidth}px`;
        slot.classList.remove('is-narrow');
        bar.classList.remove('is-narrow');
      } else {
        const {available, wide} = measure;
        slot.style.maxWidth = `${available}px`;
        slot.style.width = `${available}px`;
        if (measure.headerWidth > 900 && wide) {
          const isProject = topbarIsProjectSlot(slot);
          const arrowAllowance = isProject ? (GW_TOPBAR_PROJECT_ARROW_PX * 2) : 0;
          const fallbackBarWidth = Math.max(
            GW_TOPBAR_MIN_WIDTH,
            Math.min(GW_TOPBAR_STABLE_MAX_WIDTH, available - arrowAllowance)
          );
          bar.style.width = `${fallbackBarWidth}px`;
          bar.style.minWidth = `${GW_TOPBAR_MIN_WIDTH}px`;
          bar.style.maxWidth = `${fallbackBarWidth}px`;
        }
        slot.classList.toggle('is-narrow', !wide);
        bar.classList.toggle('is-narrow', !wide);
      }
      bar.classList.remove('is-compact');
      const statusRunner = node.querySelector?.('[data-gw-topbar-runner]');
      const statusOverflow = (statusRunner ? statusRunner.scrollWidth : node.scrollWidth) > (node.clientWidth || 0) + 1;
      if (node.clientWidth < GW_TOPBAR_MIN_STATUS_WIDTH && (bar.classList.contains('is-narrow') || statusOverflow)) {
        bar.classList.add('is-compact');
      }
    }
  }
  function topbarSyncActionButton(bar, state) {
    if (!bar) return;
    const container = bar.firstElementChild || bar;
    let btn = container.querySelector?.('.gw-topbar-action-btn') || null;
    if (!state.action || !state.action.label) {
      if (btn) {
        if (bar.ownerDocument?.activeElement === btn && typeof btn.blur === 'function') {
          try { btn.blur(); } catch (_) {}
        }
        if (typeof btn.remove === 'function') btn.remove();
        if (typeof bar.__gwResetFocus === 'function') bar.__gwResetFocus();
      }
      return;
    }
    if (!btn && bar.ownerDocument?.createElement) {
      btn = bar.ownerDocument.createElement('button');
      btn.type = 'button';
      btn.className = 'gw-topbar-action-btn';
      btn.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        if (topbarEngine) topbarEngine.triggerAction();
      });
      container.appendChild(btn);
    }
    if (btn && btn.textContent !== state.action.label) {
      btn.textContent = state.action.label;
    }
  }
  function topbarRender(state) {
    let overflowSeen = false;
    let scrollDuration = 0;
    for (const node of topbarBarNodes) {
      if (!node || !node.nodeType) continue;
      let runner = node.querySelector?.('[data-gw-topbar-runner]');
      if (!runner && node.ownerDocument?.createElement) {
        runner = node.ownerDocument.createElement('span');
        runner.setAttribute('data-gw-topbar-runner', '');
        node.textContent = '';
        node.appendChild(runner);
      } else if (!runner) {
        runner = node;
      }
      if (runner.textContent !== state.text) runner.textContent = state.text;
      const bar = node.closest?.('.gw-topbar-msg-bar');
      if (bar) {
        topbarSyncActionButton(bar, state);
        if ((!state.action || state.phase === 'idle') && typeof bar.__gwSyncPause === 'function') {
          bar.__gwSyncPause();
        }
        bar.classList.remove('is-compact');
        const runnerOverflow = (runner?.scrollWidth || node.scrollWidth || 0) > (node.clientWidth || 0) + 1;
        if (node.clientWidth < GW_TOPBAR_MIN_STATUS_WIDTH && (bar.classList.contains('is-narrow') || runnerOverflow)) {
          bar.classList.add('is-compact');
        }
        if (bar.dataset) {
          bar.dataset.gwTopbarCollapse = 'expanded';
          bar.dataset.gwTopbarTextVisible = '1';
        }
        if (typeof bar.removeAttribute === 'function') bar.removeAttribute('aria-hidden');
      }
      const activeTone = normalizeTopbarTone(state.tone) || 'info';
      node.classList.toggle('is-danger', activeTone === 'danger');
      node.setAttribute('aria-busy', state.phase === 'progress' ? 'true' : 'false');
      if (node.dataset) {
        node.dataset.gwTopbarPhase = state.phase;
        node.dataset.gwTopbarTone = activeTone;
      }
      const viewportWidth = node.clientWidth || 0;
      const contentWidth = runner.scrollWidth || 0;
      const overflow = viewportWidth > 0 && contentWidth > viewportWidth + 1;
      if (overflow && !node.dataset?.gwTopbarNoScroll) {
        const distance = contentWidth - viewportWidth;
        const duration = state.reducedMotion ? 30 : Math.max(4, Math.round((distance / 60 + 1.2) * 10) / 10);
        if (node.dataset) node.dataset.gwTopbarScrolling = '1';
        node.style.setProperty('--gw-topbar-scroll-distance', `${distance}px`);
        node.style.setProperty('--gw-topbar-scroll-duration', `${duration}s`);
        overflowSeen = true;
        scrollDuration = Math.max(scrollDuration, duration * 1000);
      } else {
        if (node.dataset) delete node.dataset.gwTopbarScrolling;
        node.style.removeProperty('--gw-topbar-scroll-distance');
        node.style.removeProperty('--gw-topbar-scroll-duration');
      }
    }
    if (topbarEngine) topbarEngine.notifyScrolling(overflowSeen, overflowSeen ? scrollDuration : 0);
  }
  function bindTopbarInteractions(doc) {
    const bars = [...new Set(topbarBarNodes.map(n => n.closest?.('.gw-topbar-msg-bar')).filter(Boolean))];
    for (const bar of bars) {
      if (typeof bar.addEventListener !== 'function') continue;
      let hovered = false;
      let focused = false;
      const isFocusInsideBar = () => {
        const active = bar.ownerDocument?.activeElement;
        if (!active || active === bar.ownerDocument?.body) return false;
        return typeof bar.contains === 'function' ? Boolean(bar.contains(active)) : false;
      };
      const syncPause = () => {
        if (focused && bar.ownerDocument && 'activeElement' in bar.ownerDocument && !isFocusInsideBar()) {
          focused = false;
        }
        if (topbarEngine) topbarEngine.setPaused(hovered || focused);
      };
      const resetFocus = () => {
        focused = isFocusInsideBar();
        syncPause();
      };
      bar.__gwSyncPause = syncPause;
      bar.__gwResetFocus = resetFocus;
      const onEnter = () => { hovered = true; syncPause(); };
      const onLeave = () => { hovered = false; syncPause(); };
      const onFocusIn = () => { focused = true; syncPause(); };
      const onFocusOut = event => {
        const nextTarget = event?.relatedTarget;
        focused = Boolean(nextTarget && typeof bar.contains === 'function' && bar.contains(nextTarget));
        syncPause();
      };
      bar.addEventListener('mouseenter', onEnter);
      bar.addEventListener('mouseleave', onLeave);
      bar.addEventListener('focusin', onFocusIn);
      bar.addEventListener('focusout', onFocusOut);
      topbarInteractionCleanup.push(() => {
        delete bar.__gwSyncPause;
        delete bar.__gwResetFocus;
        bar.removeEventListener('mouseenter', onEnter);
        bar.removeEventListener('mouseleave', onLeave);
        bar.removeEventListener('focusin', onFocusIn);
        bar.removeEventListener('focusout', onFocusOut);
      });
    }
    if (typeof ResizeObserver === 'function') {
      const header = doc.querySelector?.('.topbar-master-deck');
      const {left, right} = topbarClusters(doc);
      const targets = [header, left, right].filter(Boolean);
      if (targets.length) {
        topbarResizeObserver = new ResizeObserver(() => topbarScheduleMeasure());
        targets.forEach(t => { try { topbarResizeObserver.observe(t); } catch (_) {} });
      }
    }
    if (typeof doc?.fonts?.ready?.then === 'function') {
      doc.fonts.ready.then(() => topbarScheduleMeasure()).catch(() => {});
    }
  }
  function bindTopbarMessageBridge() {
    if (typeof window === 'undefined' || window.__gwTopbarMessageBound || typeof window.addEventListener !== 'function') return;
    window.__gwTopbarMessageBound = true;
    window.addEventListener('message', event => {
      if (!event || event.origin !== window.location.origin) return;
      const payload = event.data;
      if (!payload || typeof payload !== 'object' || payload.type !== 'gw-topbar-status') return;
      if (payload.op === 'clear') {
        window.GWTopbarStatus.clear();
      } else if (payload.op === 'announce') {
        const opts = (payload.options && typeof payload.options === 'object') ? payload.options : {};
        window.GWTopbarStatus.announce(payload.message, {
          phase: opts.phase,
          tone: opts.tone,
          durationMs: opts.durationMs
        });
      }
    });
  }
  function bindTopbarStatus(doc = document) {
    topbarCleanupObservers();
    const nodes = topbarStatusNodes(doc);
    if (!nodes.length) return null;
    topbarBarNodes = nodes;
    const previous = topbarEngine ? topbarEngine.snapshot() : null;
    topbarEngine = topbarEngine || createTopbarStatusEngine({
      render: topbarRender,
      now: () => Date.now()
    });
    const idle = nodes[0].getAttribute('data-gw-idle-text');
    if (idle) topbarEngine.configure({idleText: idle});
    else if (previous) topbarEngine.configure({idleText: previous.idleText});
    bindTopbarInteractions(doc);
    bindTopbarMessageBridge();
    topbarApplyWidths();
    topbarRender(topbarEngine.snapshot());
    return topbarEngine;
  }
  window.GWTopbarStatus = Object.freeze({
    createEngine: createTopbarStatusEngine,
    bind: bindTopbarStatus,
    classify: classifyTopbarStatus,
    measureWidths: topbarMeasureWidths,
    configure(options) { return topbarEngine ? topbarEngine.configure(options) : null; },
    announce(message, options) { return topbarEngine ? topbarEngine.announce(message, options) : null; },
    settle(token, message, options) { return topbarEngine ? topbarEngine.settle(token, message, options) : false; },
    clear() { return topbarEngine ? topbarEngine.clear() : undefined; },
    setPaused(paused) { return topbarEngine ? topbarEngine.setPaused(paused) : undefined; },
    triggerAction() { return topbarEngine ? topbarEngine.triggerAction() : false; },
    snapshot() { return topbarEngine ? topbarEngine.snapshot() : null; },
    CONSTANTS: Object.freeze({
      MIN_WIDTH: GW_TOPBAR_MIN_WIDTH,
      STABLE_MAX_WIDTH: GW_TOPBAR_STABLE_MAX_WIDTH,
      TTL: GW_TOPBAR_TTL,
      TEXT_FADE_MS: GW_TOPBAR_TEXT_FADE_MS,
      BASE_HEIGHT_PX: GW_TOPBAR_BASE_HEIGHT_PX
    })
  });
  if (typeof window.showWorkbenchToast !== 'function') {
    window.showWorkbenchToast = function showWorkbenchToast(message, isError = false, actionLabel = '', onAction = null, durationMs = GW_TOPBAR_TTL) {
      const action = (actionLabel && typeof onAction === 'function')
        ? {label: String(actionLabel), onClick: onAction}
        : null;
      return window.GWTopbarStatus.announce(message, {
        phase: 'done',
        tone: isError ? 'danger' : 'info',
        durationMs: (Number.isFinite(Number(durationMs)) && Number(durationMs) > 0) ? Number(durationMs) : GW_TOPBAR_TTL,
        action
      });
    };
    window.showWorkbenchToast.__gwDefault = true;
  }

  function init() {
    seedInitialRouteScripts();
    loadWorkbenchShortcuts();
    loadWorkbenchOmnibar();
    loadGlobalAgentDrawer();
    bindGlobalAgentSurface();
    standardRightDeck();
    bindTopbarThemeToggle();
    bindComfyControl();
    injectTrash();
    bindTopbarStatus(document);
    if (!window.__gwTopbarResizeBound) {
      window.__gwTopbarResizeBound = true;
      window.addEventListener('resize', () => topbarScheduleMeasure());
    }
    syncNavPills(location.href);
    window.GWTextSurface?.enhanceAll?.(document);
    scheduleStartupNotice();
  }
  function shellWorkspace() { return activeRouteWorkspace || targetWorkspace(document); }
  function targetWorkspace(doc) {
    return doc.querySelector('.app-shell-workspace')
      || doc.querySelector('#homeWorkspace, #workspace, #agentsWorkspace')
      || doc.querySelector('.topbar-master-deck')?.nextElementSibling
      || doc.querySelector('#homeWorkspace, #workspace, #agentsWorkspace, main, .app-shell-workspace')
      || doc.body;
  }
  function firstSidebar(workspace) {
    return workspace?.querySelector(':scope > aside')
      || workspace?.querySelector('aside.gw-page-side, aside')
      || null;
  }
  function syncRouteDeck(doc) {
    const currentHeader = document.querySelector('.topbar-master-deck');
    const nextHeader = doc.querySelector('.topbar-master-deck');
    const currentDeck = currentHeader?.querySelector(':scope > .recessed-deck-slot');
    const nextDeck = nextHeader?.querySelector(':scope > .recessed-deck-slot');
    if (!currentHeader || !nextHeader || !currentDeck || !nextDeck) return;

    // 顶栏上层同样包含页级元素（例如工程标题、首页专用渐变定义）。
    // 只替换上层和下层内容，保留 header 外壳，确保路由后的 deck 与整页加载一致。
    const currentUpper = [...currentHeader.children].find(node =>
      node !== currentDeck && !node.classList.contains('absolute')
    );
    const nextUpper = [...nextHeader.children].find(node =>
      node !== nextDeck && !node.classList.contains('absolute')
    );
    if (currentUpper && nextUpper) {
      currentUpper.replaceWith(document.importNode(nextUpper, true));
    }
    currentDeck.replaceWith(document.importNode(nextDeck, true));
    // QIN-820 AC4：SPA 替换顶栏上层后立即同步执行首帧居中测量，杜绝先贴左再瞬移居中。
    topbarBarNodes = topbarStatusNodes(document);
    topbarApplyWidths();
  }
  function syncRouteBody(doc) {
    if (!doc.body) return;
    document.body.className = doc.body.className;
    [...document.body.attributes].forEach(attribute => {
      if (attribute.name.startsWith('data-')) document.body.removeAttribute(attribute.name);
    });
    [...doc.body.attributes].forEach(attribute => {
      if (attribute.name.startsWith('data-')) document.body.setAttribute(attribute.name, attribute.value);
    });
  }
  async function runRouteScripts(doc) {
    document.querySelectorAll('script[data-gw-route-script]').forEach(script => script.remove());
    const scripts = [...doc.querySelectorAll('body > script')].filter(script => {
      const src = script.getAttribute('src') || '';
      return (src && !src.includes('workbench-shell.js') && src.includes('/static/')) || (!src && script.textContent.trim());
    });
    for (const source of scripts) {
      const key = routeScriptKey(source, doc.baseURI || location.href);
      const src = source.getAttribute('src') || '';
      if (src.includes('/controllers/assets-controller.js') && window.WorkbenchAssets) continue;
      // 外部控制器/页面模块在工作区被替换后必须重新执行；否则返回旧页面时
      // 只有新 DOM，没有旧控制器的事件与状态绑定。内联脚本仍按指纹去重，
      // 避免重复声明 const/let 造成语法错误。
      const rebindOnRoute = Boolean(src) && (src.includes('/controllers/') || src.includes('/modules/'));
      if (!rebindOnRoute && executedRouteScriptKeys.has(key)) continue;
      const script = document.createElement('script');
      [...source.attributes].forEach(attribute => {
        if (attribute.name !== 'src') script.setAttribute(attribute.name, attribute.value);
      });
      script.dataset.gwRouteScript = '1';
      if (src) {
        script.src = new URL(src, doc.baseURI || location.href).href;
        script.async = false;
        const loaded = await new Promise(resolve => {
          script.onload = () => resolve(true);
          script.onerror = () => resolve(false);
          document.body.appendChild(script);
        });
        if (loaded && !rebindOnRoute) executedRouteScriptKeys.add(key);
      } else {
        script.textContent = source.textContent;
        document.body.appendChild(script);
        executedRouteScriptKeys.add(key);
      }
    }
  }
  function disposeRouteController(href, nextHref = href) {
    const pageName = new URL(href, location.href).pathname.split('/').pop() || 'index.html';
    const nextPageName = new URL(nextHref, location.href).pathname.split('/').pop() || 'index.html';
    if (pageName === 'workflow-workbench.html') {
      try {
        window.WorkbenchWorkflow?.dispose?.();
      } catch (error) {
        console.warn('[GW shell] route controller dispose failed', pageName, error);
      }
    }
    if (pageName === 'agents.html') {
      try {
        window.WorkbenchAgents?.dispose?.();
      } catch (error) {
        console.warn('[GW shell] route controller dispose failed', pageName, error);
      }
    }
    if (pageName === 'production.html') {
      try {
        window.WorkbenchProduction?.dispose?.();
      } catch (error) {
        console.warn('[GW shell] route controller dispose failed', pageName, error);
      }
    }
    if (pageName === nextPageName) return;
    if (pageName === 'workshop.html' || pageName === 'collab.html') {
      try {
        if (pageName === 'workshop.html') window.WorkbenchWorkshop?.dispose?.();
        if (pageName === 'collab.html') window.WorkbenchCollab?.dispose?.();
      } catch (error) {
        console.warn('[GW shell] route controller dispose failed', pageName, error);
      }
    }
  }

  function refreshRouteController(href) {
    const pageName = new URL(href, location.href).pathname.split('/').pop() || 'index.html';
    const rebinders = {
      'index.html': window.WorkbenchHome?.rebind,
      'projects.html': window.WorkbenchProjects?.rebind,
      'production.html': window.WorkbenchProduction?.rebind,
      'workshop.html': window.WorkbenchWorkshop?.rebind,
      'storyboard.html': window.WorkbenchStoryboard?.rebind,
      'agents.html': window.WorkbenchAgents?.rebind,
      'assets.html': window.WorkbenchAssets?.rebind,
      'collab.html': window.WorkbenchCollab?.rebind,
      'workflow-workbench.html': window.WorkbenchWorkflow?.rebind,
    };
    try { rebinders[pageName]?.(); } catch (error) {
      console.warn('[GW shell] route controller rebind failed', pageName, error);
    }
    if (pageName === 'production.html') {
      window.WorkbenchProduction?.initRouting?.();
      window.WorkbenchProduction?.renderSceneCatalog?.();
      window.WorkbenchProduction?.renderShots?.();
    }
    if (pageName === 'workshop.html') {
      const title = document.getElementById('workshopProjectTitle');
      const projectName = String(localStorage.getItem('workspace_project_name') || '').trim();
      const cleanName = projectName.replace(/^《+|》+$/g, '').trim();
      if (title) title.textContent = cleanName ? `《${cleanName}》· 工作流` : '工作流';
    }
    window.GWTextSurface?.enhanceAll?.(document);
  }

  function showAssetSessionValidationPending(workspace, retryHref) {
    workspace.dataset.gwAssetRestorePending = 'true';
    workspace.querySelector('#assetVaultFrame')?.remove();
    const stage = workspace.querySelector('#assetVaultStage') || workspace;
    stage.replaceChildren();
    stage.style.cssText = `${stage.style.cssText || ''};min-width:0;min-height:0;display:grid;place-items:center;`;
    const panel = document.createElement('section');
    panel.dataset.gwAssetSessionPending = 'true';
    panel.setAttribute('role', 'status');
    panel.setAttribute('aria-live', 'polite');
    panel.style.cssText = 'max-width:440px;margin:24px;padding:24px;text-align:center;border:1px solid var(--line, #343842);border-radius:12px;background:var(--surface, #11141a);color:var(--text, #f0e4c6)';
    const title = document.createElement('h2');
    title.textContent = '资产库会话校验暂不可用';
    title.style.cssText = 'margin:0 0 10px;font-weight:700';
    const message = document.createElement('p');
    message.textContent = '已保留当前会话。连接恢复后重新校验即可继续；校验完成前不会显示缓存素材。';
    message.style.cssText = 'margin:0 0 18px;line-height:1.6;color:var(--muted, #a8acb6)';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'hw-btn';
    retry.dataset.gwAssetSessionRetry = 'true';
    retry.textContent = '重新校验';
    retry.addEventListener('click', () => { void navigate(retryHref, false); });
    panel.append(title, message, retry);
    stage.append(panel);
  }

  async function navigate(href, push) {
    const generation = ++routeNavigationGeneration;
    const url = new URL(href, location.href);
    if (url.origin !== location.origin) return;
    const currentWorkspace = shellWorkspace();
    if (!currentWorkspace) { location.href = url.href; return; }
    try {
      const response = await fetch(url.href, { credentials: 'same-origin', headers: { 'X-GW-Partial': '1' } });
      if (!response.ok) throw new Error('route ' + response.status);
      const html = await response.text();
      if (generation !== routeNavigationGeneration) return;
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const nextWorkspace = targetWorkspace(doc);
      const nextIsAssets = url.pathname.split('/').pop() === 'assets.html';
      const currentIsAssets = new URL(mountedRouteHref, location.href).pathname.split('/').pop() === 'assets.html';
      if (currentIsAssets && !nextIsAssets && currentWorkspace.dataset.gwAssetRestorePending !== 'true') {
        await currentWorkspace.querySelector('#assetVaultFrame')?.contentWindow?.GWAssetSessionLifecycle?.suspend?.();
        if (generation !== routeNavigationGeneration) return;
      }
      syncRouteBody(doc);
      document.querySelectorAll('style[data-gw-route-style],link[data-gw-route-style]').forEach(node => node.remove());
      // QIN-803：按文档顺序收集 head 样式/样式表及兜底收集 body 内联 <style>，防止页面误放 body 样式在 SPA 切页时丢失。
      const routeStyles = [...doc.querySelectorAll('head style, head link[rel="stylesheet"], body style')];
      for (const node of routeStyles) {
        if (node.tagName === 'SCRIPT') continue;
        const copy = node.cloneNode(true); copy.dataset.gwRouteStyle = '1'; document.head.appendChild(copy);
      }
      // 页面使用 Tailwind utility class 时，强制刷新不会经过壳层的脚本
      // 重放路径；直接导航必须让本地 Tailwind 编译器在页面自己的 head 中运行。
      const tailwindScript = [...doc.head.querySelectorAll('script[src*="tailwindcss-cdn.js"]')][0];
      if (tailwindScript && !document.querySelector('script[data-gw-tailwind-route]')) {
        const copy = document.createElement('script');
        copy.src = new URL(tailwindScript.getAttribute('src'), doc.baseURI || location.href).href;
        copy.dataset.gwTailwindRoute = '1';
        document.head.appendChild(copy);
      }
      // 无论目标是 div 工作区还是直接 main，始终替换完整根节点。
      // 这样侧边栏、页面专属根 ID 与首页控制条都不会跨页残留。
      syncRouteDeck(doc);
      disposeRouteController(mountedRouteHref, url.href);
      if (document.querySelector('[data-gw-global-trash-shared="1"]')) {
        nextWorkspace.querySelectorAll('#unifiedGlobalTrashDrawer, #unifiedGlobalTrashDrawer-backdrop').forEach(node => node.remove());
      }
      if (currentIsAssets && !nextIsAssets) {
        if (currentWorkspace.dataset.gwAssetRestorePending === 'true' && assetRouteWorkspace?.isConnected && assetRouteWorkspace !== currentWorkspace) {
          const routeParent = currentWorkspace.parentNode;
          const routeNextSibling = currentWorkspace.nextSibling;
          currentWorkspace.remove();
          const replacement = document.importNode(nextWorkspace, true);
          routeParent?.insertBefore(replacement, routeNextSibling);
          activeRouteWorkspace = replacement;
        } else {
          assetRouteWorkspace = currentWorkspace;
          currentWorkspace.hidden = true;
          currentWorkspace.inert = true;
          currentWorkspace.style.display = 'none';
          const replacement = document.importNode(nextWorkspace, true);
          currentWorkspace.after(replacement);
          activeRouteWorkspace = replacement;
        }
      } else if (nextIsAssets && assetRouteWorkspace?.isConnected && assetRouteWorkspace !== currentWorkspace) {
        const restored = assetRouteWorkspace;
        const valid = await restored.querySelector('#assetVaultFrame')?.contentWindow?.GWAssetSessionLifecycle?.resume?.();
        if (generation !== routeNavigationGeneration) return;
        if (valid === null) {
          const replacement = document.importNode(nextWorkspace, true);
          showAssetSessionValidationPending(replacement, url.href);
          currentWorkspace.replaceWith(replacement);
          activeRouteWorkspace = replacement;
        } else if (valid === false) {
          restored.remove();
          assetRouteWorkspace = null;
          const routeParent = currentWorkspace.parentNode;
          const routeNextSibling = currentWorkspace.nextSibling;
          currentWorkspace.replaceWith(document.importNode(nextWorkspace, true));
          activeRouteWorkspace = routeNextSibling?.previousElementSibling || routeParent?.lastElementChild;
        } else {
          currentWorkspace.remove();
          restored.hidden = false;
          restored.inert = false;
          restored.style.removeProperty('display');
          activeRouteWorkspace = restored;
        }
      } else if (currentIsAssets && nextIsAssets) {
        activeRouteWorkspace = currentWorkspace;
        assetRouteWorkspace = currentWorkspace;
      } else {
        const routeParent = currentWorkspace.parentNode;
        const routeNextSibling = currentWorkspace.nextSibling;
        currentWorkspace.replaceWith(document.importNode(nextWorkspace, true));
        activeRouteWorkspace = routeNextSibling?.previousElementSibling || routeParent?.lastElementChild;
        if (nextIsAssets) assetRouteWorkspace = activeRouteWorkspace;
      }
      mountedRouteHref = url.href;
      if (push) history.pushState({}, '', url.href);
      if (doc.title) document.title = doc.title;
      standardRightDeck();
      bindComfyControl();
      await runRouteScripts(doc);
      if (generation !== routeNavigationGeneration) return;
      refreshRouteController(url.href);
      if (nextIsAssets) activeRouteWorkspace?.querySelector('#assetVaultFrame')?.contentWindow?.GWAssetSessionLifecycle?.visible?.();
      syncNavPills(url.href);
      // QIN-612：切页后重新绑定中条并回到目标页空闲文案，提示不跨页持久化。
      if (topbarEngine) topbarEngine.clear();
      bindTopbarStatus(document);
      window.dispatchEvent(new CustomEvent('gw:route-loaded', { detail: { href: url.href } }));
      if (window.lucide?.createIcons) window.lucide.createIcons();
      rememberLastVisitedPage(url.href);
    } catch (error) {
      if (generation !== routeNavigationGeneration) return;
      console.warn('[GW shell] partial route failed, falling back to full navigation', error);
      location.href = url.href;
    }
  }
  function bindNavigation() {
    document.addEventListener('click', event => {
      const link = event.target.closest('.nav-pill-btn[href], .tree-node-card[href]');
      if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (link.matches('.tree-node-card') && !firstSidebar(shellWorkspace())?.contains(link)) return;
      const rawHref = link.getAttribute('href') || '';
      const targetUrl = new URL(rawHref, location.href);
      if (targetUrl.origin !== location.origin || !targetUrl.pathname.startsWith('/static/pages/') || !ROUTES[targetUrl.pathname.split('/').pop()] || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;
      event.preventDefault();
      const target = targetUrl.pathname.endsWith('/index.html') && targetUrl.searchParams.get('view') === 'settings'
        ? 'settings.html'
        : targetUrl.pathname.endsWith('/workshop.html')
          ? normalizeLegacyWorkshopUrl(targetUrl)
          : link.href;
      navigate(target, true);
    });
    window.addEventListener('popstate', () => navigate(location.href, false));
  }
  function bindSelection() {
    const selector = '.tree-node-card';
    let observer;
    function prepare() {
      const aside = firstSidebar(shellWorkspace());
      if (!aside) return;
      aside.querySelectorAll(selector).forEach(item => {
        if (!item.matches('a, button')) {
          item.setAttribute('role', 'button');
          item.tabIndex = 0;
        }
        if (!item.matches('a')) {
          const pressed = String(item.classList.contains('active'));
          if (item.getAttribute('aria-pressed') !== pressed) item.setAttribute('aria-pressed', pressed);
        }
      });
    }
    function observeSidebar() {
      observer?.disconnect();
      prepare();
      const aside = firstSidebar(shellWorkspace());
      if (!aside) return;
      observer = new MutationObserver(prepare);
      observer.observe(aside, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    }
    document.addEventListener('click', event => {
      const target = event.target.closest(selector);
      const aside = firstSidebar(shellWorkspace());
      if (!target || !aside?.contains(target) || target.matches('[disabled], [aria-disabled="true"]') || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      aside.querySelectorAll(selector).forEach(item => {
        item.classList.toggle('active', item === target);
      });
    }, true);
    document.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const target = event.target.closest(selector);
      if (!target || event.target !== target || target.matches('a, button') || !firstSidebar(shellWorkspace())?.contains(target)) return;
      event.preventDefault();
      target.click();
    });
    window.addEventListener('gw:route-loaded', observeSidebar);
    observeSidebar();
  }
  const oldInit = init;
  init = function () {
    oldInit();
    const redirected = applyStartupPreference();
    if (!redirected) rememberLastVisitedPage();
    bindNavigation();
    bindSelection();
    bindGlobalTrash();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
