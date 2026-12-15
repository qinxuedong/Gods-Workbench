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

(function(){
  const {api, escapeHtml:esc, navigate} = Workspace;
  // 统一「无后端时显式降级」（裁决第 3 项）：不得静默吞掉未接入错误。
  const NOT_INTEGRATED_TEXT = '未接入（未纳入当前切片）';
  const SERVICE_UNAVAILABLE_TEXT = '服务暂不可用';
  function degradationText(error, fallback){
    const shared = window.GWDegradation;
    if(shared && typeof shared.isNotIntegrated === 'function'){
      if(shared.isNotIntegrated(error)) return shared.NOT_INTEGRATED_MESSAGE || NOT_INTEGRATED_TEXT;
      if(shared.isServiceUnavailable(error)) return shared.SERVICE_UNAVAILABLE_MESSAGE || SERVICE_UNAVAILABLE_TEXT;
    }
    if(error && error.code === 'NOT_INTEGRATED') return NOT_INTEGRATED_TEXT;
    if(error && error.code === 'SERVICE_UNAVAILABLE') return SERVICE_UNAVAILABLE_TEXT;
    return fallback;
  }
  const q = selector => document.querySelector(selector);
  const key = 'workspace_preferences';
  const promptSourceKey = 'prompt_source_settings_v1';
  const contextPreferences = {
    contextToolbarEnabled: 'gw_context_toolbar_enabled',
    contextTreeEnabled: 'gw_context_tree_enabled',
  };
  function readContextPreference(key) {
    const value = String(localStorage.getItem(key) || '').toLowerCase();
    return !['0', 'false', 'off', 'disabled'].includes(value);
  }
  function initContextPreferences() {
    Object.entries(contextPreferences).forEach(([id, storageKey]) => {
      const checkbox = document.getElementById(id);
      if (!checkbox) return;
      try { checkbox.checked = readContextPreference(storageKey); }
      catch (_) { checkbox.disabled = true; q('#contextPreferenceState').textContent = '浏览器禁止本地存储，无法修改显示偏好。'; }
      checkbox.addEventListener('change', () => {
        try {
          localStorage.setItem(storageKey, checkbox.checked ? '1' : '0');
        } catch (_) {
          checkbox.checked = !checkbox.checked;
          q('#contextPreferenceState').textContent = '保存失败，请检查浏览器本地存储权限。';
          return;
        }
        q('#contextPreferenceState').textContent = '显示偏好已保存到此浏览器。';
        if (window.parent !== window) window.parent.postMessage({type: 'gw-context-preference-change'}, window.location.origin);
      });
    });
  }
  let preferences = {};
  let promptSourceManifest = null;
  try { preferences = JSON.parse(localStorage.getItem(key) || '{}'); } catch(e) {}
  function setSaveState(text){const state=q('#saveState');if(state) state.textContent=text;}
  function save(){localStorage.setItem(key,JSON.stringify(preferences));setSaveState('SAVED');setTimeout(()=>setSaveState('LOCAL SETTINGS'),900);}
  function readPromptSourceSettings(){
    try {
      const value = JSON.parse(localStorage.getItem(promptSourceKey) || '{}');
      return value && typeof value === 'object' ? value : {};
    } catch(e) { return {}; }
  }
  function writePromptSourceSettings(settings){
    localStorage.setItem(promptSourceKey, JSON.stringify({enabled:settings.enabled || {}, snapshotId:promptSourceManifest?.snapshotId || '', updatedAt:new Date().toISOString()}));
  }
  function promptSourceIsEnabled(sourceId){ return readPromptSourceSettings().enabled?.[sourceId] !== false; }
  // 快照号必须常显：固定快照无 snapshotId 时回退为「固定快照」，避免出现空标签。
  function promptSourceStateLabel(snapshotId, enabledCount, total){ const snapshot=snapshotId || '固定快照'; return `${snapshot} · 已启用 ${enabledCount} / ${total} 个来源`; }
  function setPromptSourceState(message){ const state=q('#promptSourceSnapshotState'); if(state) state.textContent=message; }
  function renderPromptSources(){
    const list=q('#promptSourceList');
    if(!list || !promptSourceManifest) return;
    const sources=Array.isArray(promptSourceManifest.sources) ? promptSourceManifest.sources : [];
    const enabledSettings=readPromptSourceSettings().enabled || {};
    list.innerHTML=sources.map(source=>{
      const id=String(source.id || '');
      const enabled=enabledSettings[id] !== false;
      const sourcePath=String(source.path || '').replace(/^\/+/, '');
      return `<article class="prompt-source-row ${enabled ? '' : 'is-disabled'}">
        <div class="prompt-source-toggle"><button type="button" class="toggle hw-slide-toggle ${enabled ? 'on' : ''}" role="switch" aria-checked="${enabled}" aria-label="${enabled ? '停用来源' : '启用来源'} ${esc(source.name || id)}" data-prompt-source-toggle="${esc(id)}" title="${enabled ? '停用来源' : '启用来源'}"><span class="hw-slide-peg" aria-hidden="true"></span></button></div>
        <div class="prompt-source-main">
          <strong>${esc(source.name || id)}</strong>
          ${source.homepage ? `<a href="${esc(source.homepage)}" target="_blank" rel="noopener" aria-label="打开 ${esc(source.name || id)} 主页">来源主页 ↗</a>` : ''}
        </div>
        <span class="source-count">${Number(source.count || 0)} 条</span>
        <span class="source-license">${esc(source.license || '未声明许可证')}</span>
        <details class="source-info">
          <summary>详情</summary>
          <div>
            <span>快照文件 <code>${esc(sourcePath)}</code></span>
            <span>快照时间 ${esc(promptSourceManifest.generatedAt || '—')}</span>
            <span>SHA-256 <code>${esc(source.sha256 || '—')}</code></span>
          </div>
        </details>
      </article>`;
    }).join('') || '<div class="prompt-source-loading">清单中没有可用来源。</div>';
    if(window.lucide) window.lucide.createIcons();
    const enabledCount = sources.filter(source => enabledSettings[String(source.id || '')] !== false).length;
    setPromptSourceState(promptSourceStateLabel(promptSourceManifest.snapshotId, enabledCount, sources.length));
    const snapshotState=q('#promptSourceSnapshotState');
    if(snapshotState) snapshotState.title = promptSourceManifest.snapshotId || '固定快照';
  }
  async function loadPromptSources(){
    const list=q('#promptSourceList');
    if(!list) return;
    setPromptSourceState('正在读取');
    try {
      const response=await fetch('/static/prompt-registry/manifest.json',{cache:'no-store'});
      if(!response.ok) throw new Error('本地快照清单读取失败');
      promptSourceManifest=await response.json();
      if(!Array.isArray(promptSourceManifest.sources)) throw new Error('本地快照清单格式无效');
      const settings=readPromptSourceSettings();
      const enabled={...(settings.enabled || {})};
      promptSourceManifest.sources.forEach(source=>{ if(!(source.id in enabled)) enabled[source.id]=true; });
      writePromptSourceSettings({enabled});
      renderPromptSources();
    } catch(error) {
      setPromptSourceState('读取失败');
      list.innerHTML=`<div class="prompt-source-loading">${esc(error.message || '本地快照清单读取失败')}</div>`;
    }
  }
  function setSection(section){
    if(['appearance','system'].includes(section)) section='general';
    if(![...document.querySelectorAll('[data-panel]')].some(panel=>panel.dataset.panel===section)) section='general';
    document.querySelectorAll('[data-section]').forEach(button=>{
      const selected=button.dataset.section===section;
      button.classList.toggle('active',selected);
      button.classList.toggle('engaged', selected);
      button.setAttribute('aria-pressed',String(selected));
    });
    document.querySelectorAll('[data-panel]').forEach(panel=>panel.classList.toggle('active',panel.dataset.panel===section));
    const params=new URLSearchParams(location.hash.slice(1));params.set('section',section);if(document.documentElement.classList.contains('workspace-embedded'))params.set('embedded','1');history.replaceState(null,'',`${location.pathname}${location.search}#${params.toString()}`);
  }
  // 设置页不消费项目上下文（见 BEHAVIOR-SPEC-PRODUCTION-PROJECTS-HUB.md 4.5）：
  // 旧链接或外部入口带来的 project_id 必须在进入时剔除，避免地址栏谎报一个页面并不持有的上下文。
  function stripOwnProjectParam(){
    try{
      const url=new URL(location.href);
      if(!url.searchParams.has('project_id'))return;
      url.searchParams.delete('project_id');
      history.replaceState(null,'',url.toString());
    }catch(e){}
  }
  function syncThemeToggle(theme){
    const currentTheme = theme || (window.StudioTheme?.get ? window.StudioTheme.get() : (localStorage.getItem('studio_theme') || 'dark'));
    const dark = currentTheme === 'dark';
    const toggle = q('#themeToggle');
    if(toggle){
      toggle.classList.toggle('on', dark);
      toggle.setAttribute('aria-pressed', String(dark));
    }
  }
  function init(){
    stripOwnProjectParam();
    initContextPreferences();
    q('#defaultPage').value=preferences.default_page||'index';
    document.querySelectorAll('[data-setting]').forEach(toggle=>{const name=toggle.dataset.setting;const fallback=['task_refresh','restore_page'].includes(name);const on=preferences[name]??fallback;toggle.classList.toggle('on',on);toggle.setAttribute('aria-pressed',String(on));});
    syncThemeToggle();
    setSection(new URLSearchParams(location.search).get('section')||new URLSearchParams(location.search).get('panel')||new URLSearchParams(location.hash.slice(1)).get('section')||'general');
  }
  window.addEventListener('studio-theme-change', event => {
    syncThemeToggle(event.detail?.theme);
  });
  window.addEventListener('storage', event => {
    if(['studio_theme', 'canvas_theme', 'theme'].includes(event.key)){
      syncThemeToggle();
    }
  });
  document.addEventListener('click',event=>{
    const section=event.target.closest('[data-section]');if(section)setSection(section.dataset.section);
    const toggle=event.target.closest('[data-setting]');if(toggle){const name=toggle.dataset.setting;preferences[name]=!toggle.classList.contains('on');toggle.classList.toggle('on',preferences[name]);toggle.setAttribute('aria-pressed',String(preferences[name]));save();}
    const nav=event.target.closest('[data-nav]');if(nav)navigate(nav.dataset.nav);
    if(event.target.closest('#themeToggle')){
      const current = window.StudioTheme?.get ? window.StudioTheme.get() : (localStorage.getItem('studio_theme') || 'dark');
      const target = current === 'dark' ? 'light' : 'dark';
      try {
        if(window.StudioTheme?.set){
          window.StudioTheme.set(target);
        } else {
          localStorage.setItem('studio_theme', target);
          localStorage.setItem('canvas_theme', target);
          localStorage.setItem('theme', target);
          document.documentElement.setAttribute('data-theme', target);
        }
        syncThemeToggle(target);
      } catch(err) {
        syncThemeToggle(current);
        alert('保存主题偏好失败，请检查存储设置。');
      }
    }
    if(event.target.closest('#languageToggle')){try{parent.toggleLanguage();}catch(e){}}
    const sourceToggle=event.target.closest('[data-prompt-source-toggle]');
    if(sourceToggle){
      const settings=readPromptSourceSettings();
      settings.enabled={...(settings.enabled || {}),[sourceToggle.dataset.promptSourceToggle]:!promptSourceIsEnabled(sourceToggle.dataset.promptSourceToggle)};
      writePromptSourceSettings(settings);
      renderPromptSources();
      const toggles = document.querySelectorAll('[data-prompt-source-toggle]');
      Array.from(toggles).find(button => button.dataset.promptSourceToggle === sourceToggle.dataset.promptSourceToggle)?.focus({preventScroll:true});
      return;
    }
    const sourceReload=event.target.closest('[data-prompt-source-reload]');
    if(sourceReload){ loadPromptSources(); return; }
  });
  q('#defaultPage').addEventListener('change',event=>{preferences.default_page=event.target.value;save();});

  // 团队偏好载入与保存
  api('/api/asset-registry/preferences/team').then(res => {
    const p = (res && res.preferences) || {};
    if (q('#teamNaming')) q('#teamNaming').value = p.naming_convention || '{project}_{entity}_{version}';
    if (q('#teamVisibility')) q('#teamVisibility').value = p.default_review_visibility || 'team';
  }).catch(error => {
    const label = degradationText(error, '');
    if (!label) return;
    const button = q('#btnSaveTeamPrefs');
    if (button) { button.textContent = label; button.dataset.gwDegradation = error.code === 'SERVICE_UNAVAILABLE' ? 'service_unavailable' : 'not_integrated'; }
  });

  q('#btnSaveTeamPrefs')?.addEventListener('click', async () => {
    const naming = q('#teamNaming')?.value.trim() || '{project}_{entity}_{version}';
    const visibility = q('#teamVisibility')?.value || 'team';
    try {
      q('#btnSaveTeamPrefs').disabled = true;
      q('#btnSaveTeamPrefs').textContent = '保存中…';
      await api('/api/asset-registry/preferences/team', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ naming_convention: naming, default_review_visibility: visibility }),
      });
      q('#btnSaveTeamPrefs').textContent = '已同步';
      setTimeout(() => { q('#btnSaveTeamPrefs').disabled = false; q('#btnSaveTeamPrefs').textContent = '保存同步'; }, 1200);
    } catch (e) {
      alert(`${degradationText(e, '保存失败')}: ${e.message}`);
      q('#btnSaveTeamPrefs').disabled = false;
      q('#btnSaveTeamPrefs').textContent = '保存同步';
    }
  });

  Promise.all([
    api('/api/app-info').then(value => ({ value, error: null })).catch(error => ({ value: null, error })),
    api('/api/asset-registry/status').then(value => ({ value, error: null })).catch(error => ({ value: null, error })),
  ]).then(([appResult, statusResult]) => {
    const app = appResult.value || {};
    const status = statusResult.value || {};
    const appLabel = appResult.error ? degradationText(appResult.error, '未知') : (app.version || '不可用');
    const backendLabel = statusResult.error ? degradationText(statusResult.error, '未知') : (status.backend || '不可用');
    const readyLabel = statusResult.error ? degradationText(statusResult.error, '未知') : (status.ready ? '正常' : '未就绪');
    const degraded = appResult.error || statusResult.error;
    const info = q('#systemInfo');
    if (info) info.dataset.gwDegradation = degraded ? (degraded.code === 'SERVICE_UNAVAILABLE' ? 'service_unavailable' : 'not_integrated') : 'ok';
    q('#systemInfo').innerHTML=`<div class="summary-stat"><span>工作台版本</span><strong style="font-size:var(--gw-type-body-lg)">${esc(appLabel)}</strong></div><div class="summary-stat"><span>资产后端</span><strong style="font-size:var(--gw-type-body-lg)">${esc(backendLabel)}</strong></div><div class="summary-stat"><span>注册表状态</span><strong style="font-size:var(--gw-type-body-lg)">${esc(readyLabel)}</strong></div><button class="hw-btn btn-size-sm" id="checkUpdate" style="margin-top:14px">检查更新</button>`;
    q('#checkUpdate')?.addEventListener('click',()=>{try{parent.checkForUpdates(true);}catch(e){}});
  });

  init();
  loadPromptSources();
  initRemoteWorkspaceCard();

  function initRemoteWorkspaceCard() {
    const card = q('#remoteWorkspaceCard');
    if (!card) return;

    const fallback = q('#remoteBrowserFallback');
    const bridgeStatus = q('#remoteBridgeStatus');
    const btnConnect = q('#btnConnectRemote');
    const inputUrl = q('#remoteServerUrl');
    const btnScan = q('#btnScanLan');
    const listContainer = q('#remoteDiscoveredList');
    const errBox = q('#remoteConnectError');
    const btnReturn = q('#btnReturnLocal');

    const invoke = window.__TAURI__?.core?.invoke;
    if (typeof invoke !== 'function') {
      if (fallback) fallback.classList.remove('hidden');
      if (bridgeStatus) bridgeStatus.textContent = '浏览器模式';
      const controls = q('#remoteWorkspaceControls');
      if (controls) controls.hidden = true;
      if (btnConnect) btnConnect.disabled = true;
      if (inputUrl) inputUrl.disabled = true;
      if (btnScan) btnScan.disabled = true;
      if (btnReturn) btnReturn.disabled = true;
      return;
    }

    if (bridgeStatus) bridgeStatus.textContent = '客户端在线';

    // 预填上次成功连接的远端地址（若有）
    invoke('last_server').then(saved => {
      if (saved && inputUrl) {
        inputUrl.value = saved;
      }
    }).catch(err => {
      console.warn('读取上次远端地址失败', err);
    });

    // 连接远端
    btnConnect?.addEventListener('click', async () => {
      const raw = inputUrl?.value.trim();
      if (!raw) {
        if (errBox) {
          errBox.textContent = '请输入远端工作台地址';
          errBox.classList.remove('hidden');
        }
        return;
      }
      if (errBox) errBox.classList.add('hidden');
      btnConnect.disabled = true;
      btnConnect.textContent = '连接中…';
      try {
        const res = await invoke('connect_to_server', { serverUrl: raw });
        if (res && res.destination) {
          window.location.href = res.destination;
        }
      } catch (err) {
        if (errBox) {
          errBox.textContent = typeof err === 'string' ? err : (err?.message || '连接远端失败');
          errBox.classList.remove('hidden');
        }
        btnConnect.disabled = false;
        btnConnect.textContent = '连接远端';
      }
    });

    // 扫描局域网
    btnScan?.addEventListener('click', async () => {
      btnScan.disabled = true;
      btnScan.textContent = '扫描中…';
      if (errBox) errBox.classList.add('hidden');
      try {
        const list = await invoke('discover_lan');
        if (listContainer) {
          listContainer.classList.remove('hidden');
          if (!Array.isArray(list) || list.length === 0) {
            listContainer.innerHTML = '<p class="gw-type-body-sm text-slate-400 p-2">未发现局域网内的神工坊服务</p>';
          } else {
            listContainer.innerHTML = list.map(item => {
              const url = esc(item.url || '');
              const name = esc(item.name || 'Gods Workbench');
              return `<div class="flex items-center justify-between p-2 rounded bg-white/5 border border-white/5">
                <div>
                  <span class="gw-type-body-sm text-slate-200 font-bold block">${name}</span>
                  <span class="gw-type-body-sm text-slate-400 font-mono">${url}</span>
                </div>
                <button type="button" class="hw-btn btn-size-sm" data-remote-select="${url}">选择</button>
              </div>`;
            }).join('');
            listContainer.querySelectorAll('[data-remote-select]').forEach(b => {
              b.addEventListener('click', () => {
                if (inputUrl) inputUrl.value = b.dataset.remoteSelect;
              });
            });
          }
        }
      } catch (err) {
        if (errBox) {
          errBox.textContent = typeof err === 'string' ? err : (err?.message || '扫描局域网失败');
          errBox.classList.remove('hidden');
        }
      } finally {
        btnScan.disabled = false;
        btnScan.textContent = '扫描局域网';
      }
    });

    // 返回本机工作台
    btnReturn?.addEventListener('click', async () => {
      btnReturn.disabled = true;
      btnReturn.textContent = '切换中…';
      if (errBox) errBox.classList.add('hidden');
      try {
        const res = await invoke('launch_local_backend');
        if (res && res.destination) {
          window.location.href = res.destination;
        }
      } catch (err) {
        if (errBox) {
          errBox.textContent = typeof err === 'string' ? err : (err?.message || '返回本机工作台失败');
          errBox.classList.remove('hidden');
        }
        btnReturn.disabled = false;
        btnReturn.textContent = '返回本机工作台';
      }
    });

    // 监听 URL 参数 action=scan-nas 自动触发扫描
    const params = new URLSearchParams(window.location.search);
    if (params.get('action') === 'scan-nas') {
      btnScan?.click();
    }
  }
})();
