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
 * Gods' Workbench - 智能体神经中枢控制器 (agents-controller.js)
 */

window.WorkbenchAgents = (function () {
  'use strict';

  // 内置示例目录仅作本地展示；GET 配置摘要只证明已配置，不代表 Provider 可达。
  // 模型调用只由用户明确提交测试意图触发，并提示可能计费且不自动重试。
  const state = {
    agents: [
      { id: 'aura-01', name: '编导 · AURA 调度中枢', role: '剧集主干策划、节奏编排与跨阶段托管', roleKey: 'director', skills: ['episode-planning', 'script-outline', 'cross-stage-orchestrator'], status: 'not_integrated', model: '等待服务端配置', active: true, route: '/static/pages/production.html?stage=S1' },
      { id: 'reviewer-02', name: '审片 · 质量门禁官', role: '剧本/分镜一致性审核、退回返修与门禁裁决', roleKey: 'reviewer', skills: ['script-review', 'storyboard-audit', 'gate-keeper'], status: 'not_integrated', model: '等待服务端配置', active: false, route: '/static/pages/production.html?stage=S2' },
      { id: 'asset-03', name: '资产管家 · 设定母库', role: '角色/场景/道具跨集复用与 S3 定妆资产治理', roleKey: 'asset_steward', skills: ['asset-lookdev', 'ip-registry', 'consistency-guard'], status: 'not_integrated', model: '等待服务端配置', active: false, route: '/static/pages/production.html?stage=S3' },
      { id: 'script-03', name: '分镜 · 视觉镜头规划师', role: '镜头语法拆解、S4 分镜设计与 S5 样片提示词', roleKey: 'storyboard', skills: ['shot-breakdown', 'cinematography-meta', 'i2v-prompting'], status: 'not_integrated', model: '等待服务端配置', active: false, route: '/static/pages/workshop.html' },
      { id: 'duty-05', name: '值班员 · 托管巡检官', role: '全工作台后台任务队列监控、预算守卫与中断恢复', roleKey: 'duty_officer', skills: ['queue-monitor', 'budget-guard', 'checkpoint-recovery'], status: 'not_integrated', model: '等待服务端配置', active: false, route: '/static/pages/production.html?stage=S6' }
    ],
    traces: [],
    traceUnsubscribe: null,
    auraScopeHandler: null,
    chatProviders: [],
    selectedProviderId: '',
    configurationStatus: 'unknown',
    requestInFlight: false,
    projectId: null,
    projectName: null,
    // 用户在页面上显式选择过项目后置为 true，用于丢弃初始化校验的晚到结果。
    projectChoicePinned: false,
    agentConfigReady: false,
    agentConfigProfiles: [],
    lifecycleGen: 0,
    disposed: false,
    requestAbortController: null,
    copyFeedbackTimer: null,
    projectSelectNode: null,
    projectSelectHandler: null,
    providerNode: null,
    providerChangeHandler: null,
    modelNode: null,
    modelChangeHandler: null
  };

  const esc = str => String(str ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  function isAgentsRoutePathname() {
    if (typeof window === 'undefined' || !window.location) return false;
    let pathname = typeof window.location.pathname === 'string' ? window.location.pathname : '';
    if (!pathname && typeof window.location.href === 'string' && window.location.href) {
      try {
        pathname = new URL(window.location.href, window.location.origin || 'http://localhost').pathname;
      } catch (_) {
        pathname = '';
      }
    }
    if (!pathname) return false;
    const normalized = pathname.replace(/\/+$/, '');
    return normalized === 'agents.html' || normalized.endsWith('/agents.html');
  }

  function isAgentsPageMounted() {
    return !state.disposed && isAgentsRoutePathname() && Boolean(document.getElementById('agentsMain'));
  }

  function isGenerationAlive(gen) {
    return !state.disposed && gen === state.lifecycleGen && isAgentsRoutePathname() && Boolean(document.getElementById('agentsMain'));
  }

  function formatShortProjectId(projectId) {
    const raw = String(projectId || '').trim();
    if (raw.length <= 16) return raw;
    return `${raw.slice(0, 4)}...${raw.slice(-6)}`;
  }

  function clearCopyFeedbackTimer() {
    if (state.copyFeedbackTimer) {
      clearTimeout(state.copyFeedbackTimer);
      state.copyFeedbackTimer = null;
    }
  }

  function setCopyFeedback(message, isError = false) {
    const statusEl = document.getElementById('agentCopyProjectIdStatus');
    const copyBtn = document.getElementById('agentCopyProjectIdBtn');
    if (statusEl) {
      statusEl.textContent = message;
      statusEl.setAttribute('data-copy-state', isError ? 'error' : (message ? 'copied' : 'idle'));
      statusEl.style.color = isError ? 'var(--gw-danger, #f87171)' : 'var(--gold-primary, #dfc384)';
    }
    if (copyBtn) {
      copyBtn.setAttribute('data-copy-state', isError ? 'error' : (message ? 'copied' : 'idle'));
    }
  }

  async function copyProjectId(projectId) {
    const targetId = String(projectId || state.projectId || '').trim();
    if (!targetId || state.disposed) return false;
    clearCopyFeedbackTimer();
    const gen = state.lifecycleGen;
    try {
      const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : null;
      if (!clipboard || typeof clipboard.writeText !== 'function') {
        throw new Error('clipboard_unavailable');
      }
      await clipboard.writeText(targetId);
      if (!isGenerationAlive(gen)) return false;
      setCopyFeedback('已复制', false);
      state.copyFeedbackTimer = setTimeout(() => {
        state.copyFeedbackTimer = null;
        if (isGenerationAlive(gen)) setCopyFeedback('', false);
      }, 2000);
      return true;
    } catch (_) {
      if (!isGenerationAlive(gen)) return false;
      setCopyFeedback('复制失败', true);
      state.copyFeedbackTimer = setTimeout(() => {
        state.copyFeedbackTimer = null;
        if (isGenerationAlive(gen)) setCopyFeedback('', false);
      }, 3000);
      return false;
    }
  }

  function resolveAgentRoute(route) {
    try {
      const url = new URL(route, window.location.origin);
      if (state.projectId) url.searchParams.set('project_id', state.projectId);
      else url.searchParams.delete('project_id');
      return `${url.pathname}${url.search}${url.hash}`;
    } catch (_) {
      return route;
    }
  }

  function resolveProjectId() {
    try {
      const urlId = new URLSearchParams(window.location?.search || '').get('project_id');
      return urlId && urlId.trim() ? urlId.trim() : null;
    } catch (_) {
      return null;
    }
  }

  function renderProjectContext() {
    if (state.disposed || !isAgentsRoutePathname()) return;
    let bar = document.getElementById('agentProjectContextBar');
    if (!state.projectId) {
      clearCopyFeedbackTimer();
      if (bar) bar.remove();
      return;
    }
    const main = document.getElementById('agentsMain');
    if (!main) return;
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'agentProjectContextBar';
      if (typeof main.insertBefore === 'function') {
        main.insertBefore(bar, main.firstChild);
      } else if (typeof main.prepend === 'function') {
        main.prepend(bar);
      } else if (typeof main.appendChild === 'function') {
        main.appendChild(bar);
      }
    }
    bar.className = 'col-span-12 champagne-card px-3 py-1.5 flex min-w-0 items-center justify-between gap-2';
    if (!bar.style) bar.style = {};
    bar.style.cssText = 'font-size:var(--gw-type-body-sm, 12px);line-height:var(--gw-leading-label-md, 16px);min-height:36px';
    const rawId = String(state.projectId);
    const safeId = esc(rawId);
    const safeName = state.projectName ? esc(state.projectName) : '';
    const displayLabel = safeName || esc(formatShortProjectId(rawId));
    bar.setAttribute('data-project-id', rawId);
    bar.setAttribute('title', `当前项目 ID：${rawId}`);
    bar.innerHTML = `
      <div class="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
        <span class="truncate font-semibold" style="color:var(--gw-text)" data-project-id="${safeId}" title="当前项目 ID：${safeId}">当前项目：${displayLabel}</span>
        <button type="button" id="agentCopyProjectIdBtn" class="hw-btn btn-size-sm shrink-0 inline-flex items-center gap-1 px-2 py-0.5 whitespace-nowrap" data-project-id="${safeId}" title="复制完整项目 ID：${safeId}" aria-label="复制项目 ID" style="font-size:var(--gw-type-label-md, 11px);line-height:var(--gw-leading-label-md, 16px)">
          <i data-lucide="copy" class="h-3 w-3" aria-hidden="true"></i>
          <span>复制 ID</span>
        </button>
        <span id="agentCopyProjectIdStatus" role="status" aria-live="polite" class="shrink-0 font-mono whitespace-nowrap" style="font-size:var(--gw-type-label-md, 11px);line-height:var(--gw-leading-label-md, 16px);color:var(--gw-text-muted)"></span>
      </div>
      <div class="flex shrink-0 items-center">
        <a href="/static/pages/projects.html" id="agentBackToProjectLink" class="hw-btn hw-btn-sm flex items-center gap-1.5 whitespace-nowrap" title="返回项目中心">
          <span>回到项目中心</span>
          <i data-lucide="arrow-up-right" class="h-3.5 w-3.5" aria-hidden="true"></i>
        </a>
      </div>
    `;
    const copyBtn = bar.querySelector?.('#agentCopyProjectIdBtn') || document.getElementById('agentCopyProjectIdBtn');
    if (copyBtn && typeof copyBtn.addEventListener === 'function') {
      copyBtn.addEventListener('click', () => { void copyProjectId(rawId); });
    }
    // 下拉框的选择值由 agent-tasks.js 独占负责；这里只渲染上下文栏，不回写选择。
    if (window.lucide) window.lucide.createIcons();
  }

  // URL 项目只在有效项目间切换；智能体内显式选择时可首次写入地址栏。
  function syncAddressBarProject(projectId) {
    try {
      const url = new URL(window.location.href);
      const current = url.searchParams.get('project_id');
      if ((current || '') === (projectId || '')) return;
      if (projectId) url.searchParams.set('project_id', projectId);
      else url.searchParams.delete('project_id');
      window.history.replaceState({}, '', url);
    } catch (_) {}
  }

  function setProjectId(id, name, options = {}) {
    state.projectId = id ? String(id).trim() : null;
    state.projectName = name ? String(name).trim() : null;
    // 只有校验通过的项目才允许落盘，避免地址栏里的无效 ID 覆盖掉已记住的有效项目。
    const persist = options.persist !== false;
    try {
      if (state.projectId && persist) window.localStorage?.setItem('workspace_project_id', state.projectId);
    } catch (_) {}
    // 显式选择项目时同步地址栏；无项目态会清除失效参数。
    syncAddressBarProject(state.projectId);
    renderProjectContext();
    const openProdBtn = document.getElementById('agentOpenProductionBtn');
    if (openProdBtn) {
      openProdBtn.setAttribute('href', state.projectId ? `production.html?project_id=${encodeURIComponent(state.projectId)}` : 'production.html');
    }
    renderAgents();
  }

  function getProjectId() {
    return state.projectId;
  }

  // 只有 URL 明确带入的有效项目才自动绑定；本地记忆与首个项目都不作为默认值。
  // 选项渲染与赋值归 agent-tasks.js 独占，这里只校验上下文并渲染上下文栏，
  // 避免两个异步请求竞争重绘同一个下拉框。
  function validateProjectContext(candidateId, gen = state.lifecycleGen) {
    const reqOpts = { credentials: 'same-origin' };
    if (state.requestAbortController?.signal) reqOpts.signal = state.requestAbortController.signal;
    return fetch('/api/asset-registry/projects?archived=false&deleted=false', reqOpts)
      .then(res => (res && res.ok ? res.json() : null))
      .then(payload => {
        if (!isGenerationAlive(gen)) return null;
        if (!payload || !Array.isArray(payload.projects)) return null;
        // 用户在初始化期间已经显式选择项目时，晚到的校验结果不得覆盖该选择。
        if (state.projectChoicePinned) return null;
        const projects = payload.projects.filter(item => item && item.project_id && !item.archived_at && !item.deleted_at);
        const matched = candidateId && projects.find(item => String(item.project_id) === String(candidateId));
        if (matched) {
          setProjectId(matched.project_id, matched.name);
        } else {
          setProjectId(null, null, { persist: false });
        }
        return null;
      })
      .catch(() => null);
  }

  function getAgent(id) {
    return state.agents.find(a => a.id === id) || null;
  }

  function renderAgents() {
    const list = document.getElementById('agentList');
    if (!list) return;
    const currentFocus = document.activeElement;
    const focusedId = currentFocus && list.contains(currentFocus) ? currentFocus.dataset.agentSelection : null;

    list.innerHTML = state.agents.map(ag => `
      <div class="relative pl-5">
        <div class="absolute left-[-6px] top-[17px] w-[6px] h-[1.5px] bg-[#dfc384]/60 pointer-events-none"></div>
        <div class="tree-node-card ${ag.active ? 'active' : ''} p-2 cursor-pointer transition relative" role="button" tabindex="0" data-agent-selection="${esc(ag.id)}" aria-pressed="${ag.active}" onclick="WorkbenchAgents.selectAgent('${ag.id}')" onkeydown="if(event.target===this&&(event.key==='Enter'||event.key===' ')){event.preventDefault();WorkbenchAgents.selectAgent('${ag.id}')}" aria-label="选择 ${esc(ag.name)}">
          <div class="card-connector-pin"></div>
          <div class="flex items-center justify-between mb-1">
            <div class="font-bold text-slate-100 gw-type-body-md truncate">${esc(ag.name)}</div>
            ${ag.route && state.projectId ? `<a href="${esc(resolveAgentRoute(ag.route))}" class="btn-hw-round shrink-0" title="打开剧本架构师路由" aria-label="打开剧本架构师路由" onclick="event.stopPropagation()"><span class="btn-hw-round-inner"><i data-lucide="external-link" class="w-3 h-3" aria-hidden="true"></i></span></a>` : ''}
            <span class="gw-type-body-sm font-mono px-1 py-0.5 rounded-full ${ag.status === 'configured' ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30' : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'}"${ag.status !== 'configured' ? ' data-gw-degradation="' + ag.status + '"' : ''}>
              ${ag.status === 'configured' ? 'Provider 已配置' : (ag.status === 'not_integrated' ? '未配置' : (ag.status === 'service_unavailable' ? '配置读取失败' : '配置读取中'))}
            </span>
          </div>
          <div class="gw-type-body-sm text-slate-400 truncate mb-1">${esc(ag.role)}</div>
          <div class="gw-type-body-sm font-mono text-[#dfc384] truncate">${esc(ag.model)}</div>
        </div>
      </div>
    `).join('');
    if (focusedId) [...list.querySelectorAll('[data-agent-selection]')].find(button => button.dataset.agentSelection === focusedId)?.focus();
    if (window.lucide) window.lucide.createIcons();
  }

  function renderTraces() {
    const container = document.getElementById('agentTraceStream');
    if (!container) return;
    if (!state.traces.length) {
      container.innerHTML = '<div class="aura-trace-empty">等待剧本架构师执行记录…</div>';
      return;
    }
    container.innerHTML = state.traces.map(t => {
      let tagColor = 'text-[#dfc384] bg-[#dfc384]/15 border-[#dfc384]/30';
      if (t.tag === 'TOOL') tagColor = 'text-cyan-300 bg-cyan-500/15 border-cyan-500/30';
      if (t.tag === 'THINK') tagColor = 'text-purple-300 bg-purple-500/15 border-purple-500/30';
      if (t.tag === 'EXEC') tagColor = 'text-emerald-400 bg-emerald-500/15 border-emerald-500/30';

      return `
        <div class="aura-trace-row" role="button" tabindex="0" data-aura-trace-id="${esc(t.id)}" aria-expanded="false" title="点击展开详情">
          <div class="aura-trace-summary gw-type-body-sm">
            <span class="gw-type-body-sm font-mono text-slate-500 shrink-0 pt-0.5">${esc(t.time)}</span>
            <span class="gw-type-body-sm font-mono px-1 py-0.5 rounded border ${tagColor} shrink-0 font-bold">${esc(t.tag)}</span>
            <span class="aura-trace-summary-text text-slate-200 leading-relaxed font-body">${esc(t.summary || t.text || '')}</span>
          </div>
          <pre class="aura-trace-detail" data-aura-trace-detail hidden>${esc(t.detail || t.text || t.summary || '')}</pre>
        </div>
      `;
    }).join('');

    container.querySelectorAll('[data-aura-trace-id]').forEach(row => {
      const detail = row.querySelector('[data-aura-trace-detail]');
      const collapse = () => { row.classList.remove('is-expanded'); row.setAttribute('aria-expanded', 'false'); if (detail) detail.hidden = true; };
      const expand = () => { row.classList.add('is-expanded'); row.setAttribute('aria-expanded', 'true'); if (detail) detail.hidden = false; };
      row.addEventListener('click', () => row.classList.contains('is-expanded') ? collapse() : expand());
      row.addEventListener('mouseleave', collapse);
      row.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); row.classList.contains('is-expanded') ? collapse() : expand(); } });
    });

    container.scrollTop = container.scrollHeight;
  }

  function appendTrace(trace) {
    if (!trace?.id || state.traces.some(item => item.id === trace.id)) return;
    state.traces.push(trace);
    state.traces = state.traces.slice(-80);
    renderTraces();
  }

  function renderSkillRouting(agent) {
    const active = agent || state.agents.find(a => a.active) || state.agents[0];
    const summaryEl = document.getElementById('agentActiveRoleSummary');
    if (summaryEl && active) {
      summaryEl.textContent = `${active.name} · ${active.role}`;
    }
    const tagsEl = document.getElementById('agentSkillTags');
    if (tagsEl && active) {
      const skills = Array.isArray(active.skills) ? active.skills : [];
      tagsEl.innerHTML = skills.map(skill => `<span class="gw-cockpit-chip" data-agent-skill="${esc(skill)}">#${esc(skill)}</span>`).join('');
    }
  }

  function selectAgent(id) {
    const restoreFocus = document.getElementById('agentList')?.contains(document.activeElement);
    state.agents.forEach(a => a.active = (a.id === id));
    renderAgents();
    if (restoreFocus) {
      const selected = document.querySelector('#agentList .active');
      if (selected) { selected.tabIndex = 0; selected.focus(); }
    }
    const found = state.agents.find(a => a.id === id);
    renderSkillRouting(found);
    const titleEl = document.getElementById('currentAgentTitle');
    if (titleEl && found) {
      titleEl.textContent = `${found.name} (思维链路与技能路由)`;
    }
    if (found?.route) {
      const route = resolveAgentRoute(found.route);
      try { localStorage.setItem('gwb_agent_route', route); } catch (_) {}
      window.dispatchEvent(new CustomEvent('gw-agent-route', {detail: {agentId: found.id, route}}));
    }
  }

  let agentProviderStatus = 'unknown';

  function metricSelectionKey() {
    const provider = document.getElementById('agentProviderSelect');
    const model = document.getElementById('agentModelSelect');
    return `${provider?.value || state.selectedProviderId || ''}\u0000${model?.value || ''}`;
  }

  function clearAgentMetrics(reason) {
    const throughput = document.getElementById('agentThroughputReadout');
    const latency = document.getElementById('agentLatencyReadout');
    const label = reason === 'configuration_changed' ? '配置已切换，需重新测量' : '尚未测量';
    if (throughput) {
      throughput.textContent = `吞吐: ${label}`;
      throughput.className = 'px-1.5 py-0.5 rounded bg-black/60 text-amber-300';
      throughput.setAttribute('data-gw-degradation', 'not_measured');
      throughput.title = '仅显示用户主动发送消息后，由上游 usage 与单调时钟计算的端到端输出 tokens/s';
    }
    if (latency) {
      latency.textContent = `时延: ${label}`;
      latency.className = 'px-1.5 py-0.5 rounded bg-black/60 text-amber-300';
      latency.setAttribute('data-gw-degradation', 'not_measured');
      latency.title = '仅显示同一次真实 Chat Completions 请求的服务端端到端耗时';
    }
  }

  function applyAgentMetrics(metrics, failureReason) {
    const throughput = document.getElementById('agentThroughputReadout');
    const latency = document.getElementById('agentLatencyReadout');
    const validKind = metrics && metrics.kind === 'end_to_end_output_tokens_per_second';
    const validTokens = validKind && Number.isSafeInteger(metrics.output_tokens) && metrics.output_tokens >= 0;
    const validElapsed = validKind && typeof metrics.elapsed_seconds === 'number'
      && Number.isFinite(metrics.elapsed_seconds) && metrics.elapsed_seconds > 0;
    const validRate = validKind && typeof metrics.tokens_per_second === 'number'
      && Number.isFinite(metrics.tokens_per_second) && metrics.tokens_per_second >= 0;
    const reason = String((metrics && metrics.unavailable_reason) || failureReason || 'metrics_unavailable');
    if (throughput) {
      if (validTokens && validElapsed && validRate) {
        throughput.textContent = `端到端输出: ${metrics.tokens_per_second.toFixed(2)} tokens/s`;
        throughput.className = 'px-1.5 py-0.5 rounded bg-black/60 text-cyan-300';
        throughput.removeAttribute('data-gw-degradation');
        throughput.title = `上游报告输出 ${metrics.output_tokens} token；来源 ${String(metrics.usage_source || 'unknown')}；Provider ${String(metrics.provider_id || 'unknown')} / 模型 ${String(metrics.model || 'unknown')}。不是解码速度。`;
      } else {
        throughput.textContent = '端到端输出: 不可用';
        throughput.className = 'px-1.5 py-0.5 rounded bg-black/60 text-amber-300';
        throughput.setAttribute('data-gw-degradation', 'metrics_unavailable');
        throughput.title = `本次无可验证吞吐读数（${reason}），未使用文本长度估算。`;
      }
    }
    if (latency) {
      if (validElapsed) {
        latency.textContent = `端到端耗时: ${(metrics.elapsed_seconds * 1000).toFixed(0)} ms`;
        latency.className = 'px-1.5 py-0.5 rounded bg-black/60 text-cyan-300';
        latency.removeAttribute('data-gw-degradation');
        latency.title = '服务端从请求发出到完整响应体收齐的单调时钟耗时；不是浏览器网络延迟';
      } else {
        latency.textContent = '端到端耗时: 不可用';
        latency.className = 'px-1.5 py-0.5 rounded bg-black/60 text-amber-300';
        latency.setAttribute('data-gw-degradation', 'metrics_unavailable');
        latency.title = `本次无有效端到端耗时（${reason}）。`;
      }
    }
  }

  function selectedProvider() {
    const node = document.getElementById('agentProviderSelect');
    const providerId = String(node?.value || state.selectedProviderId || '');
    return state.chatProviders.find(item => item.provider_id === providerId && item.configured) || null;
  }

  function refreshModelOptions(preferredModel, options = {}) {
    const providerNode = document.getElementById('agentProviderSelect');
    const modelNode = document.getElementById('agentModelSelect');
    const selected = selectedProvider();
    if (!modelNode) return;
    const models = selected && Array.isArray(selected.models) ? selected.models : [];
    modelNode.innerHTML = models.map(model => `<option value="${esc(model)}">${esc(model)}</option>`).join('');
    const desired = models.includes(preferredModel) ? preferredModel
      : (selected && models.includes(selected.default_model) ? selected.default_model : (models[0] || ''));
    modelNode.value = desired;
    modelNode.disabled = !selected || models.length === 0 || state.requestInFlight;
    if (providerNode && options.syncProviderDisabled !== false) {
      providerNode.disabled = !state.chatProviders.some(item => item.configured) || state.requestInFlight;
    }
    const aura = state.agents.find(item => item.id === 'aura-01');
    if (aura) aura.model = desired || '等待服务端配置';
    const mount = document.getElementById('agentModelMount');
    if (mount) mount.textContent = desired || '等待服务端配置';
    renderAgents();
  }

  function applyAgentProviderStatus() {
    state.agents.forEach(agent => {
      if (agent.id === 'aura-01') {
        agent.status = agentProviderStatus;
      } else if (agent.id === 'script-03') {
        agent.status = state.agentConfigReady ? 'configured' : 'not_integrated';
      } else {
        agent.status = 'not_integrated';
      }
    });
    renderAgents();
  }

  async function loadAgentTextConfiguration(gen = state.lifecycleGen) {
    try {
      const response = await fetch('/api/agent/config', {
        method: 'GET',
        credentials: 'same-origin',
        headers: {'Accept': 'application/json'},
        signal: state.requestAbortController?.signal || AbortSignal.timeout(10000)
      });
      const body = await response.json().catch(() => null);
      if (!isGenerationAlive(gen)) return;
      if (response.ok && body && body.ready === true && Array.isArray(body.profiles) && body.profiles.length > 0) {
        state.agentConfigReady = true;
        state.agentConfigProfiles = body.profiles;
        const scriptAgent = state.agents.find(a => a.id === 'script-03');
        if (scriptAgent) {
          scriptAgent.status = 'configured';
          const first = body.profiles[0];
          scriptAgent.model = `${first.provider_id || ''} · ${first.model || ''}`;
        }
      } else {
        state.agentConfigReady = false;
        state.agentConfigProfiles = [];
        const scriptAgent = state.agents.find(a => a.id === 'script-03');
        if (scriptAgent) scriptAgent.status = 'not_integrated';
      }
    } catch (_) {
      if (!isGenerationAlive(gen)) return;
      state.agentConfigReady = false;
      state.agentConfigProfiles = [];
      const scriptAgent = state.agents.find(a => a.id === 'script-03');
      if (scriptAgent) scriptAgent.status = 'not_integrated';
    }
    if (!isGenerationAlive(gen)) return;
    applyAgentProviderStatus();
  }

  async function loadChatConfiguration(gen = state.lifecycleGen) {
    try {
      const response = await fetch('/api/chat/config', {
        method: 'GET',
        credentials: 'same-origin',
        headers: {'Accept': 'application/json'},
        signal: state.requestAbortController?.signal || AbortSignal.timeout(10000)
      });
      const body = await response.json().catch(() => null);
      if (!isGenerationAlive(gen)) return;
      if (!response.ok || !body || !Array.isArray(body.providers)) {
        throw new Error(`配置状态读取失败（HTTP ${response.status}）`);
      }
      state.chatProviders = body.providers.filter(item => item && typeof item.provider_id === 'string'
        && Array.isArray(item.models) && typeof item.configured === 'boolean');
      state.configurationStatus = String(body.configuration_status || 'not_configured');
      const usable = state.chatProviders.filter(item => item.configured);
      state.selectedProviderId = usable.some(item => item.provider_id === body.default_provider_id)
        ? body.default_provider_id : (usable.length === 1 ? usable[0].provider_id : '');
      agentProviderStatus = usable.length ? 'configured' : 'not_integrated';
      const providerNode = document.getElementById('agentProviderSelect');
      if (providerNode) {
        providerNode.innerHTML = '<option value="">请选择服务端 Provider</option>' + usable.map(item =>
          `<option value="${esc(item.provider_id)}">${esc(item.provider_id)}${item.source === 'legacy_environment' ? ' · 环境兼容配置' : ''}</option>`
        ).join('');
        providerNode.value = state.selectedProviderId;
      }
      refreshModelOptions();
    } catch (_) {
      if (!isGenerationAlive(gen)) return;
      state.chatProviders = [];
      state.selectedProviderId = '';
      state.configurationStatus = 'unavailable';
      agentProviderStatus = 'service_unavailable';
      const providerNode = document.getElementById('agentProviderSelect');
      if (providerNode) {
        providerNode.innerHTML = '<option value="">Provider 配置不可读取</option>';
        providerNode.disabled = true;
      }
      refreshModelOptions();
    }
    if (!isGenerationAlive(gen)) return;
    applyAgentProviderStatus();
    const bus = document.getElementById('agentBusStatus');
    if (bus) {
      if (agentProviderStatus === 'configured') {
        bus.textContent = 'Provider 已配置 · 尚未试请求';
        bus.className = 'gw-type-body-sm font-mono text-cyan-300';
        bus.setAttribute('title', '仅 GET /api/chat/config 读取服务端配置；尚未连接或发送模型请求');
        bus.removeAttribute('data-gw-degradation');
      } else if (agentProviderStatus === 'not_integrated') {
        bus.textContent = 'Provider 未配置';
        bus.className = 'gw-type-body-sm font-mono text-amber-300';
        bus.setAttribute('title', '服务端没有可用的 Chat Provider 配置；页面加载未触发生成');
        bus.setAttribute('data-gw-degradation', 'not_integrated');
      } else {
        bus.textContent = '配置状态不可用';
        bus.className = 'gw-type-body-sm font-mono text-amber-300';
        bus.setAttribute('title', 'Chat 配置状态读取失败；页面加载未触发生成');
        bus.setAttribute('data-gw-degradation', 'service_unavailable');
      }
    }
    clearAgentMetrics('not_measured');
  }

  function unbindChatSelection() {
    if (state.providerNode && state.providerChangeHandler) {
      state.providerNode.removeEventListener?.('change', state.providerChangeHandler);
    }
    if (state.modelNode && state.modelChangeHandler) {
      state.modelNode.removeEventListener?.('change', state.modelChangeHandler);
    }
    state.providerNode = null;
    state.providerChangeHandler = null;
    state.modelNode = null;
    state.modelChangeHandler = null;
  }

  function bindChatSelection() {
    unbindChatSelection();
    const providerNode = document.getElementById('agentProviderSelect');
    const modelNode = document.getElementById('agentModelSelect');
    state.providerNode = providerNode;
    state.modelNode = modelNode;
    state.providerChangeHandler = () => {
      state.selectedProviderId = String(providerNode.value || '');
      refreshModelOptions(undefined, { syncProviderDisabled: false });
      clearAgentMetrics('configuration_changed');
    };
    state.modelChangeHandler = () => clearAgentMetrics('configuration_changed');
    providerNode?.addEventListener('change', state.providerChangeHandler);
    modelNode?.addEventListener('change', state.modelChangeHandler);
  }

  // QIN-748：付费发送前走黑金自定义确认弹窗；仅当公共确认模块未加载时保底回退原生 confirm。
  async function confirmPaidSend() {
    const confirmModal = window.WorkbenchChatConfirm;
    if (confirmModal && typeof confirmModal.confirmSend === 'function') {
      return Boolean(await confirmModal.confirmSend());
    }
    return window.confirm('即将向服务端配置的真实模型发送此消息，可能产生费用。本次不会自动重试；是否继续？');
  }

  async function sendTestPrompt(e) {
    e?.preventDefault?.();
    if (state.requestInFlight) return;
    const input = document.getElementById('agentPromptInput');
    if (!input || !String(input.value || '').trim()) return;
    const provider = selectedProvider();
    const modelNode = document.getElementById('agentModelSelect');
    const model = String(modelNode?.value || '');
    if (!provider || !provider.models.includes(model)) {
      clearAgentMetrics('configuration_changed');
      alert('请选择一个已由服务端配置的 Provider 与模型；本次未发送请求。');
      return;
    }
    if (!(await confirmPaidSend())) return;

    const gen = state.lifecycleGen;
    const selectionKey = metricSelectionKey();
    const val = String(input.value).trim();
    input.value = '';
    state.requestInFlight = true;
    const button = document.getElementById('agentSendButton');
    const providerNode = document.getElementById('agentProviderSelect');
    if (button) button.disabled = true;
    if (providerNode) providerNode.disabled = true;
    if (modelNode) modelNode.disabled = true;
    clearAgentMetrics('not_measured');

    const operation = `AURA 测试执行 · ${val}`;
    const publish = (tag, summary, detail, status) => window.AuraTraceBus?.publish?.({
      tag, summary, detail, agentId: 'aura-01', route: 'aura-test', operation, stage: 'agent-test', status,
    });
    publish('INPUT', `已接收：${val}`, {message_chars: val.length, provider_id: provider.provider_id, model}, 'running');
    try {
      const response = await fetch('/api/chat/agent', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        credentials: 'same-origin',
        body: JSON.stringify({message: val, provider_id: provider.provider_id, model}),
        signal: AbortSignal.timeout(35000)
      });
      const body = await response.json().catch(() => null);
      if (!isGenerationAlive(gen)) return;
      const currentSelectionKey = metricSelectionKey();
      if (currentSelectionKey === selectionKey) {
        if (response.ok) applyAgentMetrics(body?.metrics, 'metrics_missing');
        else applyAgentMetrics(body?.detail?.metrics, body?.detail?.metrics?.unavailable_reason || 'provider_error');
      }
      if (!response.ok) {
        const code = body?.detail?.code || '';
        const message = body?.detail?.message || `智能体请求失败（HTTP ${response.status}）`;
        const kind = code === 'CHAT_NOT_INTEGRATED' || code === 'CHAT_PROVIDER_NOT_CONFIGURED' ? 'not_integrated' : 'service_unavailable';
        publish('THINK', `本次模型请求未成功：${message}`, {route: '/api/chat/agent', code, http_status: response.status, provider_id: provider.provider_id, model}, kind);
        publish('EXEC', `未产生可用执行结果（${code || response.status}）`, {message_chars: val.length, result: kind}, kind);
        return;
      }
      const text = body && typeof body.reply === 'string' ? body.reply : '';
      publish('THINK', 'AURA 已获得服务端核实 Provider/模型的真实响应', {
        route: '/api/chat/agent', http_status: response.status,
        provider_id: body.provider_id, model: body.model,
        metrics: body.metrics ? {output_tokens: body.metrics.output_tokens, elapsed_seconds: body.metrics.elapsed_seconds, tokens_per_second: body.metrics.tokens_per_second, unavailable_reason: body.metrics.unavailable_reason} : null,
      }, 'running');
      publish('EXEC', text ? text : 'Provider 返回空文本', {message_chars: val.length, result: 'ok'}, 'ok');
    } catch (error) {
      if (!isGenerationAlive(gen)) return;
      const reason = error && error.name === 'TimeoutError' ? 'request_timeout' : 'network_error';
      if (metricSelectionKey() === selectionKey) applyAgentMetrics(null, reason);
      publish('THINK', '本次模型请求未完成或超时；未自动重试', {route: '/api/chat/agent', reason, provider_id: provider.provider_id, model}, 'service_unavailable');
      publish('EXEC', '未产生可用执行结果（网络/超时）', {message_chars: val.length, result: reason}, 'service_unavailable');
    } finally {
      state.requestInFlight = false;
      if (isGenerationAlive(gen)) {
        if (button) button.disabled = false;
        if (providerNode) providerNode.disabled = !state.chatProviders.some(item => item.configured);
        if (modelNode) modelNode.disabled = !selectedProvider();
      }
    }
  }

  function createAgent() {
    // 后端确实没有智能体管理（挂载/删除）端点，属真实未接入能力，明说且不伪造。
    alert('智能体挂载未接入：后端未提供智能体管理端点，未打开任何向导，也未挂载任何模型。');
  }

  function cleanupListenersAndTimers() {
    clearCopyFeedbackTimer();
    try { state.traceUnsubscribe?.(); } catch (_) {}
    state.traceUnsubscribe = null;
    if (state.auraScopeHandler) {
      try { window.removeEventListener('gw-aura-scope', state.auraScopeHandler); } catch (_) {}
      state.auraScopeHandler = null;
    }
    if (state.projectSelectNode && state.projectSelectHandler) {
      try { state.projectSelectNode.removeEventListener?.('change', state.projectSelectHandler); } catch (_) {}
    }
    state.projectSelectNode = null;
    state.projectSelectHandler = null;
    unbindChatSelection();
    if (state.requestAbortController && typeof state.requestAbortController.abort === 'function') {
      try { state.requestAbortController.abort(); } catch (_) {}
    }
    state.requestAbortController = null;
  }

  function dispose() {
    state.disposed = true;
    state.lifecycleGen += 1;
    state.requestInFlight = false;
    cleanupListenersAndTimers();
  }

  function init() {
    cleanupListenersAndTimers();
    state.disposed = false;
    state.lifecycleGen += 1;
    state.projectChoicePinned = false;
    state.requestAbortController = typeof AbortController === 'function' ? new AbortController() : null;
    const gen = state.lifecycleGen;
    window.WorkbenchChatConfirm?.syncRecoveryControls?.();
    state.traces = window.AuraTraceBus?.history?.() || [];
    // 先按候选值渲染（不落盘），再让目录列表决定这个项目是否真的存在。
    const requestedProjectId = resolveProjectId();
    setProjectId(requestedProjectId, null, { persist: false });
    validateProjectContext(requestedProjectId, gen);
    applyAgentProviderStatus();
    renderAgents();
    renderSkillRouting();
    bindChatSelection();
    loadChatConfiguration(gen);
    loadAgentTextConfiguration(gen);
    renderTraces();
    const projectSelect = document.getElementById('agentTaskProject');
    state.projectSelectNode = projectSelect;
    state.projectSelectHandler = () => {
      const projectId = String(projectSelect.value || '').trim();
      const selected = Array.from(projectSelect.options || []).find(option => option.value === projectId);
      // 用户显式选择即锁定；初始化校验的晚到响应不得再覆盖上下文。
      state.projectChoicePinned = true;
      setProjectId(projectId || null, selected?.text || null, { persist: Boolean(projectId) });
    };
    projectSelect?.addEventListener('change', state.projectSelectHandler);
    state.traceUnsubscribe = window.AuraTraceBus?.subscribe?.(appendTrace) || null;
    state.auraScopeHandler = () => {
      if (state.disposed) return;
      state.traces = window.AuraTraceBus?.history?.() || [];
      renderTraces();
    };
    window.addEventListener('gw-aura-scope', state.auraScopeHandler);
    window.lucide?.createIcons();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  return {
    selectAgent,
    sendTestPrompt,
    createAgent,
    getProjectId,
    setProjectId,
    getAgent,
    copyProjectId,
    refreshAgentConfig: loadAgentTextConfiguration,
    dispose,
    rebind: init
  };
})();
