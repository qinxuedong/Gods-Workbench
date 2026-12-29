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
  let activeSection = 'general'; // QIN-765：供 WorkbenchContextProvider 输出当前设置分组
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
  let projectsRootLoadGen = 0;
  let projectsRootRevision = null;
  let projectsRootSaving = false;
  let projectsRootInputDirty = false;
  let projectsRootLastSavedValue = '';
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
    activeSection = section;
    document.querySelectorAll('[data-section]').forEach(button=>{
      const selected=button.dataset.section===section;
      button.classList.toggle('active',selected);
      button.classList.toggle('engaged', selected);
      button.setAttribute('aria-pressed',String(selected));
    });
    document.querySelectorAll('[data-panel]').forEach(panel=>panel.classList.toggle('active',panel.dataset.panel===section));
    const params=new URLSearchParams(location.hash.slice(1));params.set('section',section);if(document.documentElement.classList.contains('workspace-embedded'))params.set('embedded','1');history.replaceState(null,'',`${location.pathname}${location.search}#${params.toString()}`);
    if(section==='general' && q('#agentCallLimitCard')) void loadAgentCallLimit({preserveInput:true});
    if(section==='general' && q('#chatGenerationBudgetCard')) void loadChatGenerationBudget();
    if(section==='directories' && q('#projectsRootCard')) {
      void loadProjectsRoot();
    } else if (typeof cancelProjectsRootLoad === 'function') {
      cancelProjectsRootLoad();
    }
    if(section==='space-hotbox' && q('#spaceHotboxPanel')) {
      void loadSpaceHotboxSettings();
    }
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
  // ---- QIN-747 智能体单任务模型调用上限（设置页持久化配置 + 热读取提示） ----
  const agentCallLimitState = {
    generation: 0,
    saveSeq: 0,
    revision: null,
    savedValue: null,
    loading: false,
    saving: false,
    envLocked: false,
    envValid: false,
    envValue: null,
    dirty: false,
    effective: null,
  };
  const AGENT_CALL_LIMIT_MIN = 1;
  const AGENT_CALL_LIMIT_MAX = 500;
  const AGENT_CALL_LIMIT_DEFAULT = 30;
  const AGENT_CALL_LIMIT_SOURCE_LABELS = {
    env: '环境变量 GW_AGENT_MAX_MODEL_CALLS_PER_RUN',
    settings: '设置页保存值',
    default: '默认安全初值',
    env_invalid: '环境变量非法（fail-closed）',
    settings_invalid: '配置文件损坏或含非法值（fail-closed）',
  };
  async function agentCallLimitRequest(url, options = {}) {
    const response = await fetch(url, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
    });
    let data = {};
    try { data = await response.json(); } catch (_) { data = {}; }
    if (!response.ok) {
      const detail = data && data.detail && typeof data.detail === 'object' ? data.detail : {};
      const message = detail.message
        || (typeof data?.detail === 'string' ? data.detail : '')
        || `请求失败（HTTP ${response.status}）`;
      const error = new Error(message);
      error.status = response.status;
      error.code = String(detail.code || '');
      throw error;
    }
    return data;
  }
  function setAgentCallLimitStatus(message) {
    const node = q('#agentCallLimitStatus');
    if (!node) return;
    node.textContent = message || '';
    node.classList.toggle('hidden', !message);
  }
  function setAgentCallLimitError(message) {
    const node = q('#agentCallLimitError');
    if (!node) return;
    node.textContent = message || '';
    node.classList.toggle('hidden', !message);
  }
  function renderAgentCallLimitEffective(effective, suffix = '') {
    const node = q('#agentCallLimitEffective');
    if (!node) return;
    const source = String(effective?.source || '');
    const label = AGENT_CALL_LIMIT_SOURCE_LABELS[source] || source || '未知来源';
    const value = effective?.value;
    const base = value === null || value === undefined
      ? `当前未就绪：上限不可用（来源：${label}）`
      : `当前生效上限：${value} 次（来源：${label}）`;
    node.textContent = suffix ? `${base}；${suffix}` : base;
  }
  function renderAgentCallLimitNotice() {
    const notice = q('#agentCallLimitEnvNotice');
    if (!notice) return;
    if (!agentCallLimitState.envLocked) {
      notice.textContent = '';
      notice.classList.add('hidden');
      return;
    }
    notice.textContent = agentCallLimitState.envValid
      ? `当前由环境变量 GW_AGENT_MAX_MODEL_CALLS_PER_RUN=${agentCallLimitState.envValue} 锁定，此处保存值暂不生效；如需修改请调整环境变量后重启服务。`
      : '环境变量 GW_AGENT_MAX_MODEL_CALLS_PER_RUN 当前值非法，须修正为正整数或移除后重启服务；在此之前智能体任务保持未就绪。';
    notice.classList.remove('hidden');
  }
  function syncAgentCallLimitControls() {
    const input = q('#agentCallLimitInput');
    const saveBtn = q('#agentCallLimitSave');
    const reloadBtn = q('#agentCallLimitReload');
    const busy = agentCallLimitState.loading || agentCallLimitState.saving;
    if (input) {
      input.disabled = busy || agentCallLimitState.envLocked;
      if (!agentCallLimitState.loading && !agentCallLimitState.saving && !agentCallLimitState.envLocked && !agentCallLimitState.dirty && agentCallLimitState.savedValue !== null) {
        input.value = String(agentCallLimitState.savedValue);
      }
    }
    if (saveBtn) {
      saveBtn.disabled = busy || agentCallLimitState.envLocked || agentCallLimitState.revision === null;
      saveBtn.textContent = agentCallLimitState.saving ? '正在保存…' : '保存上限';
    }
    if (reloadBtn) reloadBtn.disabled = busy;
  }
  function applyAgentCallLimitSnapshot(snapshot, { preserveInput = false } = {}) {
    agentCallLimitState.revision = Number.isInteger(snapshot?.revision) ? snapshot.revision : agentCallLimitState.revision;
    agentCallLimitState.savedValue = Number.isInteger(snapshot?.max_model_calls_per_run)
      ? snapshot.max_model_calls_per_run
      : AGENT_CALL_LIMIT_DEFAULT;
    const envOverride = snapshot?.env_override || {};
    agentCallLimitState.envLocked = envOverride.active === true;
    agentCallLimitState.envValid = envOverride.valid === true;
    agentCallLimitState.envValue = Number.isInteger(envOverride.value) ? envOverride.value : null;
    const input = q('#agentCallLimitInput');
    if (input) {
      const keepUserInput = preserveInput && agentCallLimitState.dirty;
      if (!keepUserInput) {
        input.value = String(agentCallLimitState.savedValue);
        agentCallLimitState.dirty = false;
      }
    }
    agentCallLimitState.effective = snapshot?.effective || null;
    renderAgentCallLimitEffective(snapshot?.effective);
    renderAgentCallLimitNotice();
    syncAgentCallLimitControls();
  }
  async function loadAgentCallLimit({ preserveInput = false } = {}) {
    if (!q('#agentCallLimitCard')) return;
    const generation = ++agentCallLimitState.generation;
    agentCallLimitState.loading = true;
    syncAgentCallLimitControls();
    try {
      const snapshot = await agentCallLimitRequest('/api/settings/agent-call-limit');
      if (generation !== agentCallLimitState.generation) return;
      agentCallLimitState.loading = false;
      setAgentCallLimitError('');
      applyAgentCallLimitSnapshot(snapshot, { preserveInput });
    } catch (error) {
      if (generation !== agentCallLimitState.generation) return;
      agentCallLimitState.loading = false;
      setAgentCallLimitError(`读取智能体调用上限失败：${degradationText(error, error?.message || '请稍后重试')}`);
      syncAgentCallLimitControls();
    }
  }
  async function refreshAgentCallLimitEffective() {
    const generation = agentCallLimitState.generation;
    try {
      const config = await agentCallLimitRequest('/api/agent/config');
      if (generation !== agentCallLimitState.generation) return;
      const capabilities = config?.capabilities || {};
      const effective = {
        value: Number.isInteger(capabilities.max_model_calls_per_run) ? capabilities.max_model_calls_per_run : null,
        source: capabilities.model_call_limit_source || '',
      };
      agentCallLimitState.effective = effective;
      renderAgentCallLimitEffective(effective);
    } catch (_) {
      if (generation !== agentCallLimitState.generation) return;
      renderAgentCallLimitEffective(agentCallLimitState.effective, '生效状态刷新失败，可稍后重新读取');
    }
  }
  async function saveAgentCallLimit() {
    if (agentCallLimitState.saving || agentCallLimitState.loading || agentCallLimitState.envLocked) return;
    const input = q('#agentCallLimitInput');
    if (!input) return;
    const raw = String(input.value ?? '').trim();
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isInteger(value) || value < AGENT_CALL_LIMIT_MIN || value > AGENT_CALL_LIMIT_MAX) {
      setAgentCallLimitStatus('');
      setAgentCallLimitError(`单任务模型调用上限必须为 ${AGENT_CALL_LIMIT_MIN}–${AGENT_CALL_LIMIT_MAX} 的整数。`);
      return;
    }
    if (agentCallLimitState.revision === null) {
      setAgentCallLimitError('尚未读取到当前配置版本，请先点击「重新读取」。');
      return;
    }
    const generation = agentCallLimitState.generation;
    const saveSeq = ++agentCallLimitState.saveSeq;
    agentCallLimitState.saving = true;
    setAgentCallLimitError('');
    setAgentCallLimitStatus('');
    syncAgentCallLimitControls();
    try {
      const snapshot = await agentCallLimitRequest('/api/settings/agent-call-limit', {
        method: 'PUT',
        body: JSON.stringify({ max_model_calls_per_run: value, expected_version: agentCallLimitState.revision }),
      });
      if (saveSeq !== agentCallLimitState.saveSeq) return;
      agentCallLimitState.saving = false;
      agentCallLimitState.dirty = false;
      if (generation === agentCallLimitState.generation) {
        applyAgentCallLimitSnapshot(snapshot, { preserveInput: false });
        setAgentCallLimitStatus(`已保存：单任务模型调用上限 ${value} 次，立即生效（无需重启）。`);
        await refreshAgentCallLimitEffective();
      } else {
        syncAgentCallLimitControls();
      }
    } catch (error) {
      if (saveSeq !== agentCallLimitState.saveSeq) return;
      agentCallLimitState.saving = false;
      setAgentCallLimitStatus('');
      if (error?.status === 409) {
        setAgentCallLimitError('版本冲突：设置已在别处修改，请点击「重新读取」后重试（当前输入已保留）。');
      } else {
        setAgentCallLimitError(`保存智能体调用上限失败：${degradationText(error, error?.message || '原配置保持不变')}`);
      }
      syncAgentCallLimitControls();
    }
  }

  // ---- QIN-758 剧集生成输出预算档位（设置页持久化配置 + 热读取提示） ----
  const CHAT_OUTPUT_TOKEN_TIERS = [8192, 16384, 32768];
  const CHAT_OUTPUT_TIMEOUT_BY_TOKEN = { 8192: 180, 16384: 300, 32768: 600 };
  const chatGenerationBudgetState = {
    generation: 0,
    saveSeq: 0,
    revision: null,
    savedValue: null,
    selectedValue: null,
    loading: false,
    saving: false,
    loaded: false,
  };
  function setChatGenerationBudgetStatus(message) {
    const node = q('#chatGenerationBudgetStatus');
    if (!node) return;
    node.textContent = message || '';
    node.classList.toggle('hidden', !message);
  }
  function setChatGenerationBudgetError(message) {
    const node = q('#chatGenerationBudgetError');
    if (!node) return;
    node.textContent = message || '';
    node.classList.toggle('hidden', !message);
  }
  function syncChatGenerationBudgetControls() {
    const select = q('#chatGenerationBudgetSelect');
    const saveBtn = q('#chatGenerationBudgetSave');
    const reloadBtn = q('#chatGenerationBudgetReload');
    const busy = chatGenerationBudgetState.loading || chatGenerationBudgetState.saving;
    if (select) select.disabled = busy;
    if (saveBtn) {
      saveBtn.disabled = busy || chatGenerationBudgetState.revision === null;
      saveBtn.textContent = chatGenerationBudgetState.saving ? '正在保存…' : '保存档位';
    }
    if (reloadBtn) reloadBtn.disabled = busy;
  }
  function renderChatGenerationBudgetEffective(snapshot, suffix = '') {
    const node = q('#chatGenerationBudgetEffective');
    if (!node) return;
    const tokens = Number(snapshot?.max_output_tokens);
    const timeout = Number(snapshot?.timeout_seconds) || CHAT_OUTPUT_TIMEOUT_BY_TOKEN[tokens] || 180;
    const sourceLabel = snapshot?.source === 'settings' ? '设置页保存值' : '默认档位';
    const base = `当前生效档位：${tokens} tokens（超时 ${timeout} 秒，来源：${sourceLabel}）`;
    node.textContent = suffix ? `${base}；${suffix}` : base;
  }
  function applyChatGenerationBudgetSnapshot(snapshot) {
    chatGenerationBudgetState.revision = Number.isInteger(snapshot?.revision)
      ? snapshot.revision
      : chatGenerationBudgetState.revision;
    const value = Number(snapshot?.max_output_tokens);
    chatGenerationBudgetState.savedValue = CHAT_OUTPUT_TOKEN_TIERS.includes(value) ? value : 8192;
    chatGenerationBudgetState.selectedValue = chatGenerationBudgetState.savedValue;
    chatGenerationBudgetState.loaded = true;
    const select = q('#chatGenerationBudgetSelect');
    if (select) select.value = String(chatGenerationBudgetState.savedValue);
    renderChatGenerationBudgetEffective(snapshot);
    syncChatGenerationBudgetControls();
  }
  async function loadChatGenerationBudget() {
    if (!q('#chatGenerationBudgetCard')) return;
    const generation = ++chatGenerationBudgetState.generation;
    chatGenerationBudgetState.loading = true;
    syncChatGenerationBudgetControls();
    try {
      const snapshot = await agentCallLimitRequest('/api/settings/chat-generation');
      if (generation !== chatGenerationBudgetState.generation) return;
      chatGenerationBudgetState.loading = false;
      setChatGenerationBudgetError('');
      applyChatGenerationBudgetSnapshot(snapshot);
    } catch (error) {
      if (generation !== chatGenerationBudgetState.generation) return;
      chatGenerationBudgetState.loading = false;
      setChatGenerationBudgetError(`读取剧集生成输出预算失败：${degradationText(error, error?.message || '请稍后重试')}`);
      syncChatGenerationBudgetControls();
    }
  }
  async function saveChatGenerationBudget() {
    if (chatGenerationBudgetState.saving || chatGenerationBudgetState.loading) return;
    const select = q('#chatGenerationBudgetSelect');
    if (!select) return;
    const raw = String(select.value ?? '').trim();
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || !CHAT_OUTPUT_TOKEN_TIERS.includes(value)) {
      setChatGenerationBudgetStatus('');
      setChatGenerationBudgetError('输出预算档位仅允许 8192、16384 或 32768。');
      return;
    }
    if (chatGenerationBudgetState.revision === null) {
      setChatGenerationBudgetError('尚未读取到当前配置版本，请先点击「重新读取」。');
      return;
    }
    const generation = chatGenerationBudgetState.generation;
    const saveSeq = ++chatGenerationBudgetState.saveSeq;
    chatGenerationBudgetState.saving = true;
    chatGenerationBudgetState.selectedValue = value;
    setChatGenerationBudgetError('');
    setChatGenerationBudgetStatus('');
    syncChatGenerationBudgetControls();
    try {
      const snapshot = await agentCallLimitRequest('/api/settings/chat-generation', {
        method: 'PUT',
        body: JSON.stringify({ max_output_tokens: value, expected_version: chatGenerationBudgetState.revision }),
      });
      if (saveSeq !== chatGenerationBudgetState.saveSeq) return;
      chatGenerationBudgetState.saving = false;
      if (generation === chatGenerationBudgetState.generation) {
        applyChatGenerationBudgetSnapshot(snapshot);
        setChatGenerationBudgetStatus(`已保存：剧集生成输出预算 ${value} tokens，立即生效（无需重启）。`);
      } else {
        syncChatGenerationBudgetControls();
      }
    } catch (error) {
      if (saveSeq !== chatGenerationBudgetState.saveSeq) return;
      chatGenerationBudgetState.saving = false;
      setChatGenerationBudgetStatus('');
      if (error?.status === 409) {
        setChatGenerationBudgetError('版本冲突：设置已在别处修改，请点击「重新读取」后重试（当前选择已保留）。');
      } else {
        setChatGenerationBudgetError(`保存剧集生成输出预算失败：${degradationText(error, error?.message || '原配置保持不变')}`);
      }
      syncChatGenerationBudgetControls();
    }
  }

  function init(){
    stripOwnProjectParam();
    initContextPreferences();
    q('#defaultPage').value=preferences.default_page||'index';
    document.querySelectorAll('[data-setting]').forEach(toggle=>{const name=toggle.dataset.setting;const fallback=['task_refresh','restore_page'].includes(name);const on=preferences[name]??fallback;toggle.classList.toggle('on',on);toggle.setAttribute('aria-pressed',String(on));});
    syncThemeToggle();
    const callLimitInput = q('#agentCallLimitInput');
    if (callLimitInput) {
      callLimitInput.addEventListener('input', () => {
        agentCallLimitState.dirty = String(callLimitInput.value ?? '').trim() !== String(agentCallLimitState.savedValue ?? '');
      });
    }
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
    if(event.target.closest('#agentCallLimitSave')){ void saveAgentCallLimit(); return; }
    if(event.target.closest('#agentCallLimitReload')){ void loadAgentCallLimit(); return; }
    if(event.target.closest('#chatGenerationBudgetSave')){ void saveChatGenerationBudget(); return; }
    if(event.target.closest('#chatGenerationBudgetReload')){ void loadChatGenerationBudget(); return; }
    if(event.target.closest('#spaceHotboxSaveBtn')){ void saveSpaceHotboxSettings(); return; }
    if(event.target.closest('#spaceHotboxResetBtn')){ resetSpaceHotboxDraftToDefault(); return; }
    if(event.target.closest('#spaceHotboxEnabledToggle')){
      spaceHotboxState.draft.enabled = !spaceHotboxState.draft.enabled;
      spaceHotboxState.dirty = true;
      renderSpaceHotboxPanel();
      return;
    }
    const hbToggle = event.target.closest('[data-hotbox-action-toggle]');
    if(hbToggle){
      toggleSpaceHotboxAction(hbToggle.dataset.hotboxScene, hbToggle.dataset.hotboxActionToggle);
      return;
    }
    const hbMove = event.target.closest('[data-hotbox-action-move]');
    if(hbMove){
      moveSpaceHotboxAction(hbMove.dataset.hotboxScene, hbMove.dataset.hotboxActionId, Number(hbMove.dataset.hotboxActionMove));
      return;
    }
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
    q('#systemInfo').innerHTML=`<div class="summary-stat"><span>工作台版本</span><strong style="font-size:var(--gw-type-body-lg)">${esc(appLabel)}</strong></div><div class="summary-stat"><span>资产后端</span><strong style="font-size:var(--gw-type-body-lg)">${esc(backendLabel)}</strong></div><div class="summary-stat"><span>注册表状态</span><strong style="font-size:var(--gw-type-body-lg)">${esc(readyLabel)}</strong></div><div style="margin-top:14px;display:flex;align-items:center;gap:10px;flex-wrap:wrap"><button type="button" class="hw-btn btn-size-sm" id="checkUpdate">检查更新</button><button type="button" class="hw-btn hw-btn-gold btn-size-sm" id="installUpdate" style="display:none">立即升级</button><button type="button" class="hw-btn btn-size-sm" id="btnOpenStartupNotice">使用公告</button><button type="button" class="hw-btn btn-size-sm" id="btnOpenSponsorModal">赞助作者</button><span id="updateStatus" class="gw-type-body-sm font-mono" role="status" aria-live="polite" style="color:var(--gw-text-muted)"></span></div><div id="updateNotes" class="gw-type-body-sm font-mono" style="display:none;margin-top:8px;white-space:pre-wrap;color:var(--gw-text-muted)"></div>`;
    const checkBtn = q('#checkUpdate');
    const installBtn = q('#installUpdate');
    const startupNoticeBtn = q('#btnOpenStartupNotice');
    const sponsorModalBtn = q('#btnOpenSponsorModal');
    const statusEl = q('#updateStatus');
    const notesEl = q('#updateNotes');
    const resolvedAppVersion = !appResult.error && app.version ? String(app.version) : '';
    const openNoticeEntry = (tab, trigger) => {
      const options = resolvedAppVersion ? { tab, trigger, version: resolvedAppVersion } : { tab, trigger };
      if (window.GWStartupNotice && typeof window.GWStartupNotice.open === 'function') {
        void window.GWStartupNotice.open(options);
        return;
      }
      if (window.GWWorkbenchShell && typeof window.GWWorkbenchShell.openStartupNotice === 'function') {
        void window.GWWorkbenchShell.openStartupNotice(options);
      }
    };
    startupNoticeBtn?.addEventListener('click', () => openNoticeEntry('notice', startupNoticeBtn));
    sponsorModalBtn?.addEventListener('click', () => openNoticeEntry('sponsor', sponsorModalBtn));
    const resolveDesktopInvoke = () => {
      const direct = window.__TAURI__?.core?.invoke;
      if (typeof direct === 'function') return direct;
      try {
        if (window.parent && window.parent !== window) {
          const parentInvoke = window.parent.__TAURI__?.core?.invoke;
          if (typeof parentInvoke === 'function') return parentInvoke;
        }
      } catch (_) {}
      return null;
    };
    const setUpdateStatus = (state, text) => {
      if (!statusEl || statusEl.isConnected === false) return;
      const colorMap = {
        ok: '#34d399',
        available: '#dfc384',
        error: '#f87171',
        muted: 'var(--gw-text-muted)',
      };
      if (statusEl.style) statusEl.style.color = colorMap[state] || colorMap.muted;
      if (statusEl.dataset) statusEl.dataset.updateState = state;
      statusEl.textContent = text;
    };
    const mapUpdateResult = (res) => {
      const status = res && typeof res.status === 'string' ? res.status : '';
      if (status === 'up_to_date') {
        return { state: 'ok', text: (res && res.message) || '已是最新正式版本', available: false, notes: '' };
      }
      if (status === 'available') {
        const rawVer = String((res && (res.available_version || res.version)) || '').trim().replace(/^[vV]+/, '');
        return {
          state: 'available',
          text: rawVer ? `发现新版本 v${rawVer}` : ((res && res.message) || '发现新版本'),
          available: true,
          notes: res && res.release_notes ? String(res.release_notes) : '',
        };
      }
      if (status === 'unavailable') {
        return { state: 'muted', text: (res && res.message) || '当前版本暂不支持应用内自动升级', available: false, notes: '' };
      }
      if (status === 'error') {
        return { state: 'error', text: (res && res.message) || '检查更新失败，请稍后重试', available: false, notes: '' };
      }
      return { state: 'muted', text: (res && res.message) || '检查完成', available: false, notes: '' };
    };
    let checking = false;
    let installing = false;
    checkBtn?.addEventListener('click', async () => {
      if (checking || installing) return;
      const invoke = resolveDesktopInvoke();
      if (typeof invoke !== 'function') {
        setUpdateStatus('muted', '请在桌面客户端中检查更新');
        return;
      }
      checking = true;
      checkBtn.disabled = true;
      if (installBtn) installBtn.style.display = 'none';
      if (notesEl) { notesEl.style.display = 'none'; notesEl.textContent = ''; }
      setUpdateStatus('muted', '正在检查更新…');
      try {
        const res = await invoke('check_for_updates');
        const mapped = mapUpdateResult(res);
        setUpdateStatus(mapped.state, mapped.text);
        if (mapped.available && installBtn && installBtn.isConnected !== false) {
          installBtn.style.display = '';
        }
        if (mapped.available && mapped.notes && notesEl && notesEl.isConnected !== false) {
          notesEl.textContent = mapped.notes;
          notesEl.style.display = '';
        }
      } catch (err) {
        setUpdateStatus('error', `检查更新失败：${err && err.message ? err.message : String(err)}`);
      } finally {
        checking = false;
        if (checkBtn.isConnected !== false) checkBtn.disabled = false;
      }
    });
    installBtn?.addEventListener('click', async () => {
      if (installing || checking) return;
      const invoke = resolveDesktopInvoke();
      if (typeof invoke !== 'function') {
        setUpdateStatus('muted', '请在桌面客户端中检查更新');
        return;
      }
      installing = true;
      installBtn.disabled = true;
      if (checkBtn) checkBtn.disabled = true;
      setUpdateStatus('muted', '正在下载并校验更新…');
      try {
        await invoke('install_update');
        // 若宿主未触发退出重启，恢复按钮可用状态并提示用户。
        setUpdateStatus('available', '升级程序已启动，若未自动重启请重试或手动升级');
      } catch (err) {
        setUpdateStatus('error', `升级失败：${err && err.message ? err.message : String(err)}`);
      } finally {
        installing = false;
        if (installBtn.isConnected !== false) installBtn.disabled = false;
        if (checkBtn && checkBtn.isConnected !== false) checkBtn.disabled = false;
      }
    });
  });

  init();
  loadPromptSources();
  initRemoteWorkspaceCard();
  initProjectsRootCard();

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

  // QIN-753：项目媒体根路径（Projects Root）独立控制块（独立函数，便于并行 rebase）
  function cancelProjectsRootLoad() {
    projectsRootLoadGen += 1;
  }

  function formatProjectsRootBytes(bytes) {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '暂不可读取';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let idx = 0;
    while (value >= 1024 && idx < units.length - 1) {
      value /= 1024;
      idx += 1;
    }
    const digits = idx >= 2 ? 1 : 0;
    return `${value.toFixed(digits)} ${units[idx]}`;
  }

  function setProjectsRootFeedback(message, state = 'idle') {
    const box = q('#projectsRootFeedback');
    if (!box) return;
    box.textContent = message || '';
    box.dataset.state = state;
    box.setAttribute('role', state === 'error' ? 'alert' : 'status');
  }

  function setProjectsRootBusy(busy, actionLabel = '') {
    projectsRootSaving = busy;
    const input = q('#projectsRootInput');
    const btnSave = q('#btnSaveProjectsRoot');
    const btnReset = q('#btnResetProjectsRoot');
    if (input) input.disabled = busy;
    if (btnSave) {
      btnSave.disabled = busy;
      btnSave.textContent = busy && actionLabel === 'save' ? '保存中…' : '保存路径';
    }
    if (btnReset) {
      btnReset.disabled = busy;
      btnReset.textContent = busy && actionLabel === 'reset' ? '恢复中…' : '恢复默认';
    }
  }

  function applyProjectsRootSnapshot(snapshot, { preserveInput = false } = {}) {
    if (!snapshot || typeof snapshot !== 'object') return;
    if (typeof snapshot.revision === 'number' && Number.isFinite(snapshot.revision)) {
      projectsRootRevision = snapshot.revision;
    }
    const badge = q('#projectsRootSourceBadge');
    const pathEl = q('#projectsRootEffectivePath');
    const diskEl = q('#projectsRootDiskSpace');
    const input = q('#projectsRootInput');
    const source = snapshot.source || (snapshot.configured ? 'custom' : 'default');
    if (badge) {
      badge.dataset.source = source;
      badge.textContent = source === 'custom'
        ? '用户自定义'
        : (source === 'invalid' ? '配置异常' : '默认回落');
    }
    const effectivePath = snapshot.effective_projects_root || snapshot.default_projects_root || '—';
    if (pathEl) {
      pathEl.textContent = effectivePath;
      pathEl.title = effectivePath;
    }
    if (diskEl) {
      if (typeof snapshot.disk_free_bytes === 'number') {
        const freeText = formatProjectsRootBytes(snapshot.disk_free_bytes);
        const totalText = typeof snapshot.disk_total_bytes === 'number'
          ? ` / ${formatProjectsRootBytes(snapshot.disk_total_bytes)}`
          : '';
        diskEl.textContent = `可用 ${freeText}${totalText}`;
      } else {
        diskEl.textContent = '暂不可读取';
      }
    }
    const persistedValue = snapshot.projects_root || '';
    projectsRootLastSavedValue = persistedValue;
    const isFocusedEditing = Boolean(input && document.activeElement === input && projectsRootInputDirty);
    const shouldPreserveInput = Boolean(preserveInput) || projectsRootInputDirty || isFocusedEditing;
    if (input && !shouldPreserveInput) {
      input.value = persistedValue;
    }
    if (snapshot.status === 'invalid' && snapshot.error_message) {
      setProjectsRootFeedback(`当前配置不可用：${snapshot.error_message}`, 'error');
    }
  }

  async function loadProjectsRoot({ preserveInput = false, silentOnError = false } = {}) {
    const card = q('#projectsRootCard');
    if (!card) return null;
    const gen = ++projectsRootLoadGen;
    try {
      const snapshot = await api('/api/settings/projects-root');
      if (gen !== projectsRootLoadGen) return null;
      applyProjectsRootSnapshot(snapshot, { preserveInput });
      return snapshot;
    } catch (error) {
      if (gen !== projectsRootLoadGen) return null;
      if (!silentOnError) {
        const msg = degradationText(error, error?.message || '读取项目媒体根路径失败');
        setProjectsRootFeedback(msg, 'error');
        const badge = q('#projectsRootSourceBadge');
        if (badge && badge.textContent === '正在读取…') {
          badge.dataset.source = 'invalid';
          badge.textContent = '读取失败';
        }
      }
      return null;
    }
  }

  async function submitProjectsRoot({ resetDefault = false } = {}) {
    if (projectsRootSaving) return;
    const input = q('#projectsRootInput');
    const rawValue = input ? input.value.trim() : '';
    if (!resetDefault && !rawValue) {
      setProjectsRootFeedback('请输入绝对目录路径，或点击「恢复默认」。', 'error');
      return;
    }
    setProjectsRootBusy(true, resetDefault ? 'reset' : 'save');
    setProjectsRootFeedback(resetDefault ? '正在恢复默认路径…' : '正在校验并保存路径…', 'pending');
    try {
      if (projectsRootRevision === null) {
        const current = await api('/api/settings/projects-root');
        if (current && typeof current.revision === 'number') {
          projectsRootRevision = current.revision;
        }
      }
      const payload = {
        projects_root: resetDefault ? null : rawValue,
        reset_default: resetDefault,
        expected_version: projectsRootRevision || 1,
      };
      const updated = await api('/api/settings/projects-root', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      // 使早先未返回的读取失效，直接采纳写响应真值
      projectsRootLoadGen += 1;
      projectsRootInputDirty = false;
      applyProjectsRootSnapshot(updated, { preserveInput: false });
      setProjectsRootFeedback(
        resetDefault ? '已恢复默认项目媒体根路径。' : '已保存项目媒体根路径。',
        'ok'
      );
      // 写后可选刷新：刷新失败绝不否定已成功保存
      void loadProjectsRoot({ preserveInput: true, silentOnError: true });
    } catch (error) {
      const code = error?.code || error?.detail?.code || '';
      const message = error?.message || error?.detail?.message || '保存项目媒体根路径失败';
      if (code === 'VERSION_CONFLICT') {
        setProjectsRootFeedback(`保存冲突：${message}`, 'error');
      } else {
        setProjectsRootFeedback(degradationText(error, message), 'error');
      }
    } finally {
      setProjectsRootBusy(false);
    }
  }

  function initProjectsRootCard() {
    const card = q('#projectsRootCard');
    if (!card) return;
    const btnSave = q('#btnSaveProjectsRoot');
    const btnReset = q('#btnResetProjectsRoot');
    const input = q('#projectsRootInput');
    btnSave?.addEventListener('click', () => { void submitProjectsRoot({ resetDefault: false }); });
    btnReset?.addEventListener('click', () => { void submitProjectsRoot({ resetDefault: true }); });
    input?.addEventListener('input', () => {
      projectsRootInputDirty = input.value.trim() !== projectsRootLastSavedValue;
    });
    input?.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        void submitProjectsRoot({ resetDefault: false });
      }
    });
  }

  // QIN-769：Space Hotbox 空格热盒独立设置管理与 CAS 持久化
  const SPACE_HOTBOX_DEFAULT_DRAFT = () => ({
    enabled: true,
    hold_threshold_ms: 220,
    scenes: {
      canvas: [
        { id: 'run_node', label: '运行节点', enabled: true, order: 0 },
        { id: 'duplicate_node', label: '复制节点', enabled: true, order: 1 },
        { id: 'toggle_group', label: '打组 / 解组', enabled: true, order: 2 },
        { id: 'view_output', label: '查看输出资产', enabled: true, order: 3 },
        { id: 'send_to_agent', label: '交给 F1 智能体分析', enabled: true, order: 4 },
        { id: 'delete_node', label: '删除节点', enabled: true, order: 5 },
      ],
      asset: [
        { id: 'quick_preview', label: '快速预览', enabled: true, order: 0 },
        { id: 'batch_tag', label: '批量打标 / 分类', enabled: true, order: 1 },
        { id: 'send_to_canvas', label: '发送到当前项目画布', enabled: true, order: 2 },
        { id: 'send_to_agent', label: '交给 F1 智能体处理', enabled: true, order: 3 },
        { id: 'locate_or_trash', label: '定位 / 移入回收站', enabled: true, order: 4 },
      ],
    },
  });

  const spaceHotboxState = {
    revision: 1,
    busy: false,
    dirty: false,
    loaded: false,
    draft: SPACE_HOTBOX_DEFAULT_DRAFT(),
  };

  function setSpaceHotboxFeedback(message, tone = 'info') {
    const el = q('#spaceHotboxFeedback');
    if (!el) return;
    if (!message) {
      el.textContent = '';
      el.classList.add('hidden');
      return;
    }
    el.textContent = message;
    el.classList.remove('hidden');
    el.dataset.tone = tone;
    el.style.color = tone === 'error'
      ? 'var(--gw-danger, rgb(220 38 38))'
      : tone === 'success'
        ? 'var(--gw-success, rgb(22 163 74))'
        : 'var(--text-muted, inherit)';
  }

  function syncSpaceHotboxButtons() {
    const saveBtn = q('#spaceHotboxSaveBtn');
    const resetBtn = q('#spaceHotboxResetBtn');
    const thresholdInput = q('#spaceHotboxThresholdInput');
    if (saveBtn) {
      saveBtn.disabled = spaceHotboxState.busy;
      saveBtn.textContent = spaceHotboxState.busy ? '保存中…' : '保存热盒配置';
    }
    if (resetBtn) resetBtn.disabled = spaceHotboxState.busy;
    if (thresholdInput) thresholdInput.disabled = spaceHotboxState.busy;
  }

  function renderSpaceHotboxSceneList(sceneKey, containerId) {
    const container = q(containerId);
    if (!container) return;
    const items = spaceHotboxState.draft.scenes[sceneKey] || [];
    container.innerHTML = items.map((item, idx) => `
      <div class="flex items-center justify-between gap-2 p-2 rounded-lg" style="background: var(--gw-control-bg, rgb(20 23 29 / 0.6)); border: 1px solid var(--gw-border-subtle, rgb(148 163 184 / 0.2));" data-hotbox-row="${esc(item.id)}">
        <label class="flex items-center gap-2 cursor-pointer flex-1 min-w-0">
          <input type="checkbox" data-hotbox-scene="${esc(sceneKey)}" data-hotbox-action-toggle="${esc(item.id)}" ${item.enabled ? 'checked' : ''} ${spaceHotboxState.busy ? 'disabled' : ''}>
          <span class="gw-type-body-sm truncate">${esc(item.label)}</span>
        </label>
        <div class="flex items-center gap-1 shrink-0">
          <button type="button" class="hw-btn px-2 py-1 gw-type-body-sm" data-hotbox-scene="${esc(sceneKey)}" data-hotbox-action-id="${esc(item.id)}" data-hotbox-action-move="-1" ${idx === 0 || spaceHotboxState.busy ? 'disabled' : ''} aria-label="上移 ${esc(item.label)}">↑</button>
          <button type="button" class="hw-btn px-2 py-1 gw-type-body-sm" data-hotbox-scene="${esc(sceneKey)}" data-hotbox-action-id="${esc(item.id)}" data-hotbox-action-move="1" ${idx === items.length - 1 || spaceHotboxState.busy ? 'disabled' : ''} aria-label="下移 ${esc(item.label)}">↓</button>
        </div>
      </div>
    `).join('');
  }

  function renderSpaceHotboxPanel() {
    const toggle = q('#spaceHotboxEnabledToggle');
    if (toggle) {
      toggle.classList.toggle('on', Boolean(spaceHotboxState.draft.enabled));
      toggle.setAttribute('aria-checked', String(Boolean(spaceHotboxState.draft.enabled)));
    }
    const thresholdInput = q('#spaceHotboxThresholdInput');
    if (thresholdInput && document.activeElement !== thresholdInput) {
      thresholdInput.value = String(spaceHotboxState.draft.hold_threshold_ms);
    }
    const meta = q('#spaceHotboxMeta');
    if (meta) meta.textContent = `版本 v${spaceHotboxState.revision}`;
    renderSpaceHotboxSceneList('canvas', '#spaceHotboxCanvasList');
    renderSpaceHotboxSceneList('asset', '#spaceHotboxAssetList');
    syncSpaceHotboxButtons();
  }

  function toggleSpaceHotboxAction(sceneKey, actionId) {
    const list = spaceHotboxState.draft.scenes[sceneKey];
    if (!Array.isArray(list)) return;
    const target = list.find(item => item.id === actionId);
    if (!target) return;
    target.enabled = !target.enabled;
    spaceHotboxState.dirty = true;
    renderSpaceHotboxPanel();
  }

  function moveSpaceHotboxAction(sceneKey, actionId, delta) {
    const list = spaceHotboxState.draft.scenes[sceneKey];
    if (!Array.isArray(list)) return;
    const idx = list.findIndex(item => item.id === actionId);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= list.length) return;
    const [moved] = list.splice(idx, 1);
    list.splice(nextIdx, 0, moved);
    list.forEach((item, i) => { item.order = i; });
    spaceHotboxState.dirty = true;
    renderSpaceHotboxPanel();
  }

  function resetSpaceHotboxDraftToDefault() {
    if (spaceHotboxState.busy) return;
    spaceHotboxState.draft = SPACE_HOTBOX_DEFAULT_DRAFT();
    spaceHotboxState.dirty = true;
    renderSpaceHotboxPanel();
    setSpaceHotboxFeedback('已恢复默认草稿，点击「保存热盒配置」生效。', 'info');
  }

  function applySpaceHotboxSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return;
    spaceHotboxState.revision = Number(snapshot.revision) || 1;
    spaceHotboxState.loaded = true;
    spaceHotboxState.dirty = false;
    spaceHotboxState.draft = {
      enabled: Boolean(snapshot.enabled),
      hold_threshold_ms: Number(snapshot.hold_threshold_ms) || 220,
      scenes: {
        canvas: Array.isArray(snapshot.scenes?.canvas) ? snapshot.scenes.canvas.map((item, i) => ({ ...item, order: i })) : SPACE_HOTBOX_DEFAULT_DRAFT().scenes.canvas,
        asset: Array.isArray(snapshot.scenes?.asset) ? snapshot.scenes.asset.map((item, i) => ({ ...item, order: i })) : SPACE_HOTBOX_DEFAULT_DRAFT().scenes.asset,
      },
    };
    renderSpaceHotboxPanel();
  }

  async function loadSpaceHotboxSettings() {
    if (!q('#spaceHotboxPanel')) return;
    try {
      const snapshot = await agentCallLimitRequest('/api/settings/space-hotbox');
      if (!spaceHotboxState.dirty) {
        applySpaceHotboxSnapshot(snapshot);
      }
      if (snapshot?.source === 'recovered') {
        setSpaceHotboxFeedback('检测到旧配置字段异常，已自动回落安全默认值。', 'info');
      }
    } catch (error) {
      setSpaceHotboxFeedback(error?.message || '读取空格热盒配置失败，当前展示默认草稿。', 'error');
      renderSpaceHotboxPanel();
    }
  }

  async function saveSpaceHotboxSettings() {
    if (spaceHotboxState.busy) return;
    const thresholdInput = q('#spaceHotboxThresholdInput');
    const rawThreshold = Number(thresholdInput ? thresholdInput.value : spaceHotboxState.draft.hold_threshold_ms);
    if (!Number.isInteger(rawThreshold) || rawThreshold < 100 || rawThreshold > 1000) {
      setSpaceHotboxFeedback('长按触发阈值必须为 100 至 1000 之间的整数（毫秒）。', 'error');
      return;
    }
    spaceHotboxState.draft.hold_threshold_ms = rawThreshold;
    spaceHotboxState.busy = true;
    syncSpaceHotboxButtons();
    setSpaceHotboxFeedback('正在保存空格热盒配置…', 'info');
    try {
      const payload = {
        expected_version: spaceHotboxState.revision,
        enabled: Boolean(spaceHotboxState.draft.enabled),
        hold_threshold_ms: rawThreshold,
        scenes: {
          canvas: spaceHotboxState.draft.scenes.canvas.map(item => ({ id: item.id, enabled: Boolean(item.enabled) })),
          asset: spaceHotboxState.draft.scenes.asset.map(item => ({ id: item.id, enabled: Boolean(item.enabled) })),
        },
      };
      const saved = await agentCallLimitRequest('/api/settings/space-hotbox', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      applySpaceHotboxSnapshot(saved);
      setSpaceHotboxFeedback('已保存空格热盒配置，切回画布或素材库立即生效。', 'success');
      window.dispatchEvent(new CustomEvent('gw:space-hotbox-settings-updated', { detail: saved }));
      try {
        localStorage.setItem('gw:space-hotbox-settings-sync-v1', JSON.stringify({ ts: Date.now(), settings: saved }));
      } catch (_) {}
    } catch (error) {
      // 保存失败保留用户草稿，不静默回滚
      spaceHotboxState.dirty = true;
      const msg = error?.payload?.detail?.message || error?.message || '保存空格热盒配置失败，已保留当前草稿。';
      setSpaceHotboxFeedback(msg, 'error');
    } finally {
      spaceHotboxState.busy = false;
      renderSpaceHotboxPanel();
    }
  }

  const hotboxThresholdEl = q('#spaceHotboxThresholdInput');
  if (hotboxThresholdEl) {
    hotboxThresholdEl.addEventListener('input', () => {
      const parsed = Number(hotboxThresholdEl.value);
      if (Number.isFinite(parsed)) spaceHotboxState.draft.hold_threshold_ms = parsed;
      spaceHotboxState.dirty = true;
    });
  }

  // QIN-765：向全站统一上下文总线注册设置页场景读取器（单一真源）。
  (function registerWorkbenchContextProvider() {
    const entry = ['settings', () => ({
      page: '设置页',
      // 设置页不持有项目上下文（stripOwnProjectParam 会剔除 project_id），避免向总线谎报项目。
      projectId: null,
      episodeId: null,
      stage: activeSection,
      selectedAssetIds: [],
      selectedNodeIds: [],
      activeTaskIds: [],
      filters: { section: activeSection },
    }), {}];
    if (window.GWContextProvider?.register) window.GWContextProvider.register(...entry);
    else (window.__gwContextProviderQueue = window.__gwContextProviderQueue || []).push(entry);
  })();
})();
