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
 * QIN-765 全局智能体原地抽屉（GlobalAgentDrawer）。
 *
 * - 不修改 HTML/CSS 文件：惰性创建单例根节点 `#gw-global-agent-drawer` 并注入
 *   作用域样式 `<style data-gw-global-agent-drawer>`（`.gw-gad-*` + `--sf-*` 变量，
 *   兼容 dark / light 主题与 724 / 900 / 1440 / 1920 视口宽度）。
 * - 完整接入 `floating-dismissal.js` 浮层栈：`kind: 'dialog'` + `aria-modal="false"`，
 *   `Esc` 仅关闭最顶层并归还焦点，点击抽屉外部自动收起，背景可继续交互。
 * - 场景上下文胶囊来自 `WorkbenchContextProvider.getSnapshot()`，支持点击 `×` 临时摘除；
 *   摘除仅对当次发送生效，发送成功后重置。
 * - 对话调用同源 `POST /api/chat/agent`（`stream: false`，由服务端网关代发模型请求）：
 *   发送中防重、失败/未配置降级提示、关闭抽屉中止在途请求并保留草稿，迟到回包按代际丢弃。
 * - 活跃会话 ID 写入 `sessionStorage['gw.globalAgent.sessionId']`，「全屏展开」携带
 *   `session_id`（及 `project_id`）跳转 `/static/pages/agents.html`。
 */
(function globalAgentDrawer(global, document) {
  'use strict';

  const STORAGE_KEYS = Object.freeze({
    sessionId: 'gw.globalAgent.sessionId',
    draft: 'gw.globalAgent.draft',
  });
  const SESSION_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
  const DRAWER_ID = 'gw-global-agent-drawer';
  const CHAT_ENDPOINT = '/api/chat/agent';
  const AGENTS_PAGE_URL = '/static/pages/agents.html';
  const PLAN_EXECUTED_EVENT = 'gw:agent-plan-executed';
  const RESULT_PREVIEW_EVENT = 'gw:agent-result-preview';
  const PLAN_STATUS_LABELS = Object.freeze({
    pending: '待确认',
    executing: '执行中',
    executed: '已执行',
    cancelled: '已取消',
    expired: '已过期',
    failed: '执行失败',
  });
  const ACTION_KIND_LABELS = Object.freeze({
    write: '写入操作',
    batch: '批量修改',
    paid: '付费调用',
  });

  const DRAWER_CSS = [
    '.gw-gad-root{position:fixed;top:64px;right:16px;bottom:16px;left:0;z-index:1200;display:flex;justify-content:flex-end;align-items:stretch;pointer-events:none;}',
    // 主工作台 shell 页面未定义 --sf-* 变量，暗色沿用组件内语义回退值；
    // 浅色主题在抽屉根节点局部覆盖 --sf-* 语义变量，保证黑金浅色面板可读且不泄漏全局样式。
    ':where(html[data-theme="light"],html.theme-light,body[data-theme="light"],body.theme-light) .gw-gad-root{--sf-bg:#f1f0ec;--sf-surface:#ffffff;--sf-raised:#eeede8;--sf-line:rgba(45,48,45,.16);--sf-line-strong:rgba(45,48,45,.31);--sf-text:#2d302d;--sf-muted:#656a64;--sf-cyan:rgba(0,108,103,.4);--sf-cyan-soft:rgba(0,108,103,.14);--sf-amber:#8b5a0d;--sf-coral:#a8443d;--sf-primary-fill:#9bd5c0;--sf-primary-hover:#83c7ad;--sf-on-accent:#1d342d;--sf-shadow-float:0 16px 34px rgba(47,50,47,.16);}',
    '.gw-gad-root[hidden]{display:none !important;}',
    '.gw-gad-orb-active{box-shadow:0 0 24px rgba(223,195,132,.85),0 0 38px rgba(201,173,110,.5) !important;filter:brightness(1.12);outline:2px solid var(--sf-amber,#f2c66d);outline-offset:2px;}',
    '.gw-gad-panel{pointer-events:auto;width:min(440px,calc(100vw - 24px));max-width:100%;height:100%;display:flex;flex-direction:column;gap:10px;padding:14px;box-sizing:border-box;background:var(--sf-raised,#182532);color:var(--sf-text,#eef5f7);border:1px solid var(--sf-line-strong,rgba(173,205,220,.32));border-radius:var(--sf-radius-panel,8px);box-shadow:var(--sf-shadow-float,0 18px 48px rgba(0,0,0,.42));font-family:var(--sf-font-ui,"Source Han Sans CN","Microsoft YaHei",system-ui,sans-serif);font-size:var(--gw-type-body-md);line-height:22px;transform:translateX(14px);opacity:0;transition:transform .18s var(--sf-ease,cubic-bezier(.3,0,0,1)),opacity .18s ease;overflow:hidden;}',
    '.gw-gad-root.is-open .gw-gad-panel{transform:translateX(0);opacity:1;}',
    '.gw-gad-header{display:flex;align-items:center;justify-content:space-between;gap:10px;flex:0 0 auto;}',
    '.gw-gad-title-wrap{display:flex;flex-direction:column;gap:2px;min-width:0;}',
    '.gw-gad-title{font-size:var(--gw-type-headline-md);line-height:24px;font-weight:700;color:var(--sf-text,#eef5f7);}',
    '.gw-gad-subtitle{font-size:var(--gw-type-body-sm);line-height:18px;color:var(--sf-muted,#a7b5be);}',
    '.gw-gad-actions{display:flex;align-items:center;gap:6px;flex:0 0 auto;}',
    '.gw-gad-expand,.gw-gad-close{flex:0 0 auto;min-height:32px;padding:0 10px;border-radius:var(--sf-radius-control,6px);border:1px solid var(--sf-line-strong,rgba(173,205,220,.32));background:var(--sf-surface,#121c26);color:var(--sf-text,#eef5f7);font:inherit;font-size:var(--gw-type-body-sm);line-height:18px;cursor:pointer;}',
    '.gw-gad-close{min-width:32px;padding:0 8px;font-size:var(--gw-type-headline-md);line-height:24px;}',
    '.gw-gad-expand:hover,.gw-gad-close:hover{border-color:var(--sf-amber,#f2c66d);color:var(--sf-amber,#f2c66d);}',
    '.gw-gad-expand:focus-visible,.gw-gad-close:focus-visible,.gw-gad-send:focus-visible,.gw-gad-input:focus-visible,.gw-gad-capsule:focus-visible{outline:2px solid var(--sf-amber,#f2c66d);outline-offset:2px;}',
    '.gw-gad-capsules{display:flex;flex-wrap:wrap;gap:6px;flex:0 0 auto;max-height:96px;overflow-y:auto;}',
    '.gw-gad-capsules[hidden]{display:none !important;}',
    '.gw-gad-capsule{display:inline-flex;align-items:center;gap:6px;max-width:100%;padding:2px 8px;border-radius:999px;border:1px solid var(--sf-line-strong,rgba(173,205,220,.32));background:var(--sf-surface,#121c26);color:var(--sf-text,#eef5f7);font:inherit;font-size:var(--gw-type-body-sm);line-height:18px;cursor:pointer;text-align:left;white-space:normal;word-break:break-word;}',
    '.gw-gad-capsule:hover{border-color:var(--sf-coral,#ff7f78);}',
    '.gw-gad-capsule-label{min-width:0;overflow-wrap:anywhere;}',
    '.gw-gad-capsule-x{flex:0 0 auto;color:var(--sf-muted,#a7b5be);font-weight:700;}',
    '.gw-gad-messages{flex:1 1 auto;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:8px;padding:8px;border-radius:var(--sf-radius-control,6px);border:1px solid var(--sf-line,rgba(173,205,220,.16));background:var(--sf-bg,#0a1016);}',
    '.gw-gad-msg{max-width:92%;padding:6px 10px;border-radius:var(--sf-radius-control,6px);border:1px solid var(--sf-line,rgba(173,205,220,.16));white-space:pre-wrap;word-break:break-word;}',
    '.gw-gad-msg--user{align-self:flex-end;background:var(--sf-cyan-soft,rgba(105,214,255,.14));border-color:var(--sf-cyan,rgba(105,214,255,.4));}',
    '.gw-gad-msg--assistant{align-self:flex-start;background:var(--sf-surface,#121c26);}',
    '.gw-gad-msg[data-status="error"]{border-color:var(--sf-coral,#ff7f78);color:var(--sf-coral,#ff7f78);}',
    '.gw-gad-msg[data-status="aborted"]{color:var(--sf-muted,#a7b5be);}',
    '.gw-gad-error{flex:0 0 auto;padding:6px 10px;border-radius:var(--sf-radius-control,6px);border:1px solid var(--sf-coral,#ff7f78);background:rgba(255,127,120,.12);color:var(--sf-coral,#ff7f78);font-size:var(--gw-type-body-sm);line-height:18px;word-break:break-word;}',
    '.gw-gad-error[hidden]{display:none !important;}',
    '.gw-gad-composer{flex:0 0 auto;display:flex;align-items:flex-end;gap:8px;}',
    '.gw-gad-input{flex:1 1 auto;min-width:0;min-height:44px;max-height:140px;padding:8px 10px;box-sizing:border-box;resize:vertical;border-radius:var(--sf-radius-control,6px);border:1px solid var(--sf-line-strong,rgba(173,205,220,.32));background:var(--sf-surface,#121c26);color:var(--sf-text,#eef5f7);font:inherit;font-size:var(--gw-type-body-md);line-height:22px;}',
    '.gw-gad-input::placeholder{color:var(--sf-muted,#a7b5be);}',
    '.gw-gad-send{flex:0 0 auto;min-height:36px;padding:0 12px;border-radius:var(--sf-radius-control,6px);border:1px solid var(--sf-primary-fill,var(--sf-amber,#f2c66d));background:var(--sf-primary-fill,var(--sf-amber,#f2c66d));color:var(--sf-on-accent,#071018);font:inherit;font-size:var(--gw-type-body-md);font-weight:700;cursor:pointer;}',
    '.gw-gad-send:hover:not(:disabled){background:var(--sf-primary-hover,var(--sf-amber,#f2c66d));border-color:var(--sf-primary-hover,var(--sf-amber,#f2c66d));}',
    '.gw-gad-send:disabled{opacity:.55;cursor:not-allowed;}',
    '.gw-gad-status{flex:0 0 auto;font-size:var(--gw-type-body-sm);line-height:18px;color:var(--sf-muted,#a7b5be);}',
    '.gw-gad-status[hidden]{display:none !important;}',
    '.gw-gad-cards{display:flex;flex-direction:column;gap:8px;margin-top:8px;}',
    '.gw-gad-result-card,.gw-gad-plan-card{display:flex;flex-direction:column;gap:6px;padding:10px;border-radius:var(--sf-radius-control,6px);border:1px solid var(--gw-border,var(--sf-line-strong,rgba(173,205,220,.32)));background:var(--gw-surface-panel,var(--gw-surface-bg,#14171c));color:var(--gw-text,var(--sf-text,#eef5f7));font-size:var(--gw-type-body-sm);line-height:18px;}',
    '.gw-gad-plan-card{border-color:var(--sf-amber,#f2c66d);background:var(--gw-surface-panel,var(--gw-surface-bg,#171a20));}',
    ':where(html[data-theme="light"],html.theme-light,body[data-theme="light"],body.theme-light) .gw-gad-result-card{border-color:var(--gw-border,#d2cbc0);background:var(--gw-surface-panel,#f8f5ef);color:var(--gw-text,#2d302d);}',
    ':where(html[data-theme="light"],html.theme-light,body[data-theme="light"],body.theme-light) .gw-gad-plan-card{border-color:#8b5a0d;background:#fff8eb;color:var(--gw-text,#2d302d);}',
    '.gw-gad-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;}',
    '.gw-gad-card-title{font-weight:700;color:var(--gw-text,var(--sf-text,#eef5f7));}',
    ':where(html[data-theme="light"],html.theme-light,body[data-theme="light"],body.theme-light) .gw-gad-card-title{color:var(--gw-text,#2d302d);}',
    '.gw-gad-plan-badge{display:inline-flex;align-items:center;padding:1px 8px;border-radius:999px;font-size:var(--gw-type-body-sm);font-weight:700;white-space:nowrap;border:1px solid currentColor;}',
    '.gw-gad-plan-badge[data-plan-status="pending"]{color:var(--sf-amber,#f2c66d);}',
    '.gw-gad-plan-badge[data-plan-status="executing"]{color:var(--sf-cyan,#69d6ff);}',
    '.gw-gad-plan-badge[data-plan-status="executed"]{color:#5fd39f;}',
    '.gw-gad-plan-badge[data-plan-status="cancelled"],.gw-gad-plan-badge[data-plan-status="expired"]{color:var(--sf-muted,#a7b5be);}',
    '.gw-gad-plan-badge[data-plan-status="failed"]{color:var(--sf-coral,#ff7f78);}',
    ':where(html[data-theme="light"],html.theme-light,body[data-theme="light"],body.theme-light) .gw-gad-plan-badge[data-plan-status="executed"]{color:#166534;}',
    ':where(html[data-theme="light"],html.theme-light,body[data-theme="light"],body.theme-light) .gw-gad-plan-badge[data-plan-status="executing"]{color:#0b5d69;}',
    '.gw-gad-plan-meta{display:flex;flex-wrap:wrap;gap:6px 12px;color:var(--sf-muted,#a7b5be);}',
    '.gw-gad-card-items{display:flex;flex-direction:column;gap:4px;margin:2px 0;padding:0;list-style:none;}',
    '.gw-gad-card-item{display:flex;flex-direction:column;gap:2px;padding:4px 6px;border-radius:4px;background:rgba(127,140,150,.10);}',
    '.gw-gad-card-actions,.gw-gad-plan-actions{display:flex;flex-wrap:nowrap;align-items:center;gap:8px;margin-top:4px;overflow-x:auto;}',
    '.gw-gad-card-btn,.gw-gad-plan-confirm,.gw-gad-plan-cancel,.gw-gad-plan-retry{flex:0 0 auto;white-space:nowrap;min-height:30px;padding:0 10px;border-radius:var(--sf-radius-control,6px);border:1px solid var(--gw-border,var(--sf-line-strong,rgba(173,205,220,.32)));background:var(--gw-surface-bg,var(--sf-surface,#121c26));color:var(--gw-text,var(--sf-text,#eef5f7));font:inherit;font-size:var(--gw-type-body-sm);font-weight:600;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;justify-content:center;}',
    ':where(html[data-theme="light"],html.theme-light,body[data-theme="light"],body.theme-light) .gw-gad-card-btn,:where(html[data-theme="light"],html.theme-light,body[data-theme="light"],body.theme-light) .gw-gad-plan-cancel,:where(html[data-theme="light"],html.theme-light,body[data-theme="light"],body.theme-light) .gw-gad-plan-retry{border-color:var(--gw-border,#d2cbc0);background:var(--gw-surface-bg,#ffffff);color:var(--gw-text,#2d302d);}',
    '.gw-gad-plan-confirm{border-color:var(--sf-primary-fill,var(--sf-amber,#f2c66d));background:var(--sf-primary-fill,var(--sf-amber,#f2c66d));color:var(--sf-on-accent,#071018);}',
    '.gw-gad-plan-confirm:disabled,.gw-gad-plan-cancel:disabled,.gw-gad-plan-retry:disabled{opacity:.55;cursor:not-allowed;}',
    '.gw-gad-plan-error{padding:6px 8px;border-radius:4px;border:1px solid var(--sf-coral,#ff7f78);background:rgba(255,127,120,.12);color:var(--sf-coral,#ff7f78);}',
    '.gw-gad-plan-receipt{padding:6px 8px;border-radius:4px;border:1px solid rgba(95,211,159,.45);background:rgba(95,211,159,.10);display:flex;flex-direction:column;gap:4px;}',
    '.gw-gad-plan-trace{color:var(--sf-amber,#f2c66d);text-decoration:underline;font-weight:600;width:fit-content;}',
    '@media (max-width:760px){.gw-gad-root{top:8px;right:8px;bottom:8px;}.gw-gad-panel{width:calc(100vw - 16px);}}',
    '@media (prefers-reduced-motion:reduce){.gw-gad-panel{transition:none;}}',
  ].join('\n');

  const state = {
    open: false,
    sending: false,
    generation: 0,
    turnSeq: 0,
    turns: [],
    removedKeys: new Set(),
    draft: '',
    sessionId: '',
    lastTrigger: null,
    abortController: null,
    inflightPlans: new Set(),
    root: null,
    els: {},
    globalBound: false,
  };

  function storageGet(key) {
    try {
      const value = global.sessionStorage?.getItem?.(key);
      return value === null || value === undefined ? null : String(value);
    } catch (_) {
      return null;
    }
  }

  function storageSet(key, value) {
    try {
      global.sessionStorage?.setItem?.(key, String(value));
    } catch (_) {
      // 隐私模式或配额异常时退化为内存状态，不阻断抽屉开合与发送。
    }
  }

  function ensureSessionId() {
    if (state.sessionId) return state.sessionId;
    const stored = String(storageGet(STORAGE_KEYS.sessionId) || '').trim();
    if (SESSION_ID_RE.test(stored)) {
      state.sessionId = stored;
      return stored;
    }
    let seed = '';
    try {
      if (global.crypto && typeof global.crypto.randomUUID === 'function') seed = global.crypto.randomUUID();
    } catch (_) {
      seed = '';
    }
    if (!seed) seed = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    state.sessionId = `gw-agent-${String(seed).replace(/[^A-Za-z0-9_-]/g, '')}`;
    storageSet(STORAGE_KEYS.sessionId, state.sessionId);
    return state.sessionId;
  }

  function getSnapshotSafe() {
    const provider = global.GWContextProvider;
    if (provider && typeof provider.getSnapshot === 'function') {
      try {
        const snapshot = provider.getSnapshot();
        if (snapshot && typeof snapshot === 'object') return snapshot;
      } catch (_) {}
    }
    return {
      page: null,
      projectId: null,
      episodeId: null,
      stage: null,
      selectedAssetIds: [],
      selectedNodeIds: [],
      activeTaskIds: [],
      filters: {},
    };
  }

  function buildCapsules(snapshot) {
    const caps = [];
    if (snapshot?.page) caps.push({ key: 'page', label: `当前页：${snapshot.page}` });
    const projectId = snapshot?.projectId ? String(snapshot.projectId) : '';
    const episodeId = snapshot?.episodeId ? String(snapshot.episodeId) : '';
    if (projectId || episodeId) {
      const value = projectId && episodeId ? `${projectId} / ${episodeId}` : (projectId || episodeId);
      caps.push({ key: 'project', label: `当前项目：${value}` });
    }
    if (snapshot?.stage) caps.push({ key: 'stage', label: `当前阶段：${snapshot.stage}` });
    const assetCount = Array.isArray(snapshot?.selectedAssetIds) ? snapshot.selectedAssetIds.length : 0;
    if (assetCount > 0) caps.push({ key: 'selectedAssets', label: `已选 ${assetCount} 项素材` });
    const nodeCount = Array.isArray(snapshot?.selectedNodeIds) ? snapshot.selectedNodeIds.length : 0;
    if (nodeCount > 0) caps.push({ key: 'selectedNodes', label: `已选 ${nodeCount} 个节点` });
    const taskCount = Array.isArray(snapshot?.activeTaskIds) ? snapshot.activeTaskIds.length : 0;
    if (taskCount > 0) caps.push({ key: 'activeTasks', label: `进行中任务 ${taskCount} 项` });
    const filters = snapshot?.filters && typeof snapshot.filters === 'object' && !Array.isArray(snapshot.filters)
      ? Object.entries(snapshot.filters).filter(([, value]) => value !== null && value !== undefined && value !== '' && !(Array.isArray(value) && !value.length))
      : [];
    if (filters.length) {
      caps.push({
        key: 'filters',
        label: `筛选：${filters.map(([key, value]) => `${key}=${Array.isArray(value) ? value.join(',') : value}`).join('，')}`,
      });
    }
    return caps;
  }

  function buildContextPayload(snapshot, visibleKeys) {
    const payload = {};
    if (visibleKeys.has('page') && snapshot?.page) payload.page = snapshot.page;
    if (visibleKeys.has('project')) {
      if (snapshot?.projectId) payload.projectId = snapshot.projectId;
      if (snapshot?.episodeId) payload.episodeId = snapshot.episodeId;
    }
    if (visibleKeys.has('stage') && snapshot?.stage) payload.stage = snapshot.stage;
    if (visibleKeys.has('selectedAssets') && Array.isArray(snapshot?.selectedAssetIds) && snapshot.selectedAssetIds.length) {
      payload.selectedAssetIds = [...snapshot.selectedAssetIds];
    }
    if (visibleKeys.has('selectedNodes') && Array.isArray(snapshot?.selectedNodeIds) && snapshot.selectedNodeIds.length) {
      payload.selectedNodeIds = [...snapshot.selectedNodeIds];
    }
    if (visibleKeys.has('activeTasks') && Array.isArray(snapshot?.activeTaskIds) && snapshot.activeTaskIds.length) {
      payload.activeTaskIds = [...snapshot.activeTaskIds];
    }
    if (visibleKeys.has('filters') && snapshot?.filters && typeof snapshot.filters === 'object' && !Array.isArray(snapshot.filters)) {
      const filters = { ...snapshot.filters };
      if (Object.keys(filters).length) payload.filters = filters;
    }
    return payload;
  }

  function buildSystemPrompt(payload, turns) {
    const parts = [];
    if (payload && Object.keys(payload).length) {
      parts.push(`[Gods-Workbench 当前场景上下文]\n${JSON.stringify(payload)}`);
    }
    const history = (Array.isArray(turns) ? turns : [])
      .filter(turn => turn && turn.status === 'done' && turn.text && (turn.role === 'user' || turn.role === 'assistant'))
      .slice(-6)
      .map(turn => `${turn.role === 'user' ? '用户' : '智能体'}：${turn.text}`)
      .join('\n');
    if (history) parts.push(`[近期对话]\n${history}`);
    return parts.join('\n\n');
  }

  function createEl(tag, options = {}) {
    const el = document.createElement(tag);
    if (options.id) el.id = options.id;
    if (options.className) el.className = options.className;
    if (options.text !== undefined) el.textContent = String(options.text);
    if (options.attrs) {
      Object.entries(options.attrs).forEach(([key, value]) => {
        if (value !== undefined && value !== null) el.setAttribute(key, String(value));
      });
    }
    if (options.dataset) {
      Object.entries(options.dataset).forEach(([key, value]) => {
        if (value !== undefined && value !== null) el.dataset[key] = String(value);
      });
    }
    return el;
  }

  function isUsableElement(value) {
    return Boolean(value && typeof value === 'object' && typeof value.focus === 'function');
  }

  function isTopbarAgentOrb(button) {
    if (!isUsableElement(button) || !button.matches?.('.launch-orb-btn')) return false;
    if ((button.getAttribute?.('type') || '').toLowerCase() === 'submit') return false;
    if (button.closest?.('form')) return false;
    if (button.disabled || button.getAttribute?.('aria-disabled') === 'true') return false;
    const label = `${button.getAttribute?.('title') || ''} ${button.getAttribute?.('aria-label') || ''}`;
    if (!/智能体核心总线|Agent Core/i.test(label)) return false;
    return Boolean(button.closest?.('.topbar-master-deck'));
  }

  function findTopbarAgentOrb() {
    const candidates = document.querySelectorAll?.('.topbar-master-deck .launch-orb-btn') || [];
    for (const candidate of candidates) {
      if (isTopbarAgentOrb(candidate)) return candidate;
    }
    return null;
  }

  function ensureStyles() {
    if (document.querySelector?.('style[data-gw-global-agent-drawer]')) return;
    const style = document.createElement('style');
    style.setAttribute('data-gw-global-agent-drawer', '1');
    style.textContent = DRAWER_CSS;
    (document.head || document.body).appendChild(style);
  }

  function bindGlobalListeners() {
    if (state.globalBound) return;
    state.globalBound = true;
    const refresh = () => {
      if (!state.open) return;
      renderCapsules();
    };
    global.addEventListener?.('gw:route-loaded', refresh);
    global.addEventListener?.('popstate', refresh);
    global.addEventListener?.('gw:context-updated', refresh);
  }

  function ensureRoot() {
    if (state.root && state.root.isConnected) return state.root;
    bindGlobalListeners();
    ensureStyles();
    const existing = document.getElementById?.(DRAWER_ID);
    if (existing) {
      state.root = existing;
      cacheElements();
      registerWithFloating(null);
      return existing;
    }
    const root = createEl('div', {
      id: DRAWER_ID,
      className: 'gw-gad-root',
      attrs: {
        role: 'dialog',
        'aria-modal': 'false',
        'aria-label': '全局智能体抽屉',
        'aria-hidden': 'true',
        'data-floating-surface': 'gw-global-agent-drawer',
        'data-floating-dismiss': 'outside',
        'data-floating-escape': 'close-only',
      },
    });
    root.hidden = true;

    const panel = createEl('section', { className: 'gw-gad-panel' });

    const header = createEl('header', { className: 'gw-gad-header' });
    const titleWrap = createEl('div', { className: 'gw-gad-title-wrap' });
    titleWrap.appendChild(createEl('span', { className: 'gw-gad-title', text: '全局智能体' }));
    titleWrap.appendChild(createEl('span', { className: 'gw-gad-subtitle', text: '携带当前场景上下文随行处理' }));
    const actions = createEl('div', { className: 'gw-gad-actions' });
    const expand = createEl('button', {
      className: 'gw-gad-expand',
      text: '全屏展开',
      attrs: { type: 'button', title: '全屏展开智能体', 'aria-label': '全屏展开智能体' },
    });
    const close = createEl('button', {
      className: 'gw-gad-close',
      text: '×',
      attrs: { type: 'button', title: '关闭全局智能体抽屉', 'aria-label': '关闭全局智能体抽屉', 'data-floating-close': '1' },
    });
    actions.appendChild(expand);
    actions.appendChild(close);
    header.appendChild(titleWrap);
    header.appendChild(actions);

    const capsules = createEl('div', {
      className: 'gw-gad-capsules',
      attrs: { 'aria-label': '当前场景上下文' },
    });
    const messages = createEl('div', {
      className: 'gw-gad-messages',
      attrs: { role: 'log', 'aria-live': 'polite', 'aria-label': '对话记录' },
    });
    const error = createEl('div', {
      className: 'gw-gad-error',
      attrs: { role: 'alert' },
    });
    error.hidden = true;

    const composer = createEl('form', { className: 'gw-gad-composer' });
    const input = createEl('textarea', {
      className: 'gw-gad-input',
      attrs: { rows: '2', placeholder: '输入指令，Enter 发送，Shift+Enter 换行', 'aria-label': '全局智能体输入框' },
    });
    const send = createEl('button', {
      className: 'gw-gad-send',
      text: '发送',
      attrs: { type: 'submit', 'aria-label': '发送给全局智能体' },
    });
    composer.appendChild(input);
    composer.appendChild(send);

    const status = createEl('div', {
      className: 'gw-gad-status',
      text: '',
      attrs: { role: 'status', 'aria-live': 'polite' },
    });
    status.hidden = true;

    panel.appendChild(header);
    panel.appendChild(capsules);
    panel.appendChild(messages);
    panel.appendChild(error);
    panel.appendChild(composer);
    panel.appendChild(status);
    root.appendChild(panel);
    (document.body || document.documentElement).appendChild(root);

    state.root = root;
    state.els = { panel, expand, close, capsules, messages, error, composer, input, send, status };

    close.addEventListener('click', event => {
      event.preventDefault?.();
      close();
    });
    expand.addEventListener('click', event => {
      event.preventDefault?.();
      expandToFullPage();
    });
    input.addEventListener('input', () => {
      state.draft = String(input.value || '');
      storageSet(STORAGE_KEYS.draft, state.draft);
    });
    input.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.shiftKey) return;
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault?.();
      void sendMessage();
    });
    composer.addEventListener('submit', event => {
      event.preventDefault?.();
      void sendMessage();
    });
    capsules.addEventListener('click', event => {
      const capsule = event.target?.closest?.('.gw-gad-capsule');
      if (!capsule) return;
      const key = capsule.getAttribute?.('data-capsule-key') || capsule.dataset?.capsuleKey || '';
      if (!key) return;
      event.preventDefault?.();
      state.removedKeys.add(String(key));
      renderCapsules();
    });

    registerWithFloating(null);
    return root;
  }

  function cacheElements() {
    if (!state.root) return;
    state.els = {
      panel: state.root.querySelector?.('.gw-gad-panel') || null,
      expand: state.root.querySelector?.('.gw-gad-expand') || null,
      close: state.root.querySelector?.('.gw-gad-close') || null,
      capsules: state.root.querySelector?.('.gw-gad-capsules') || null,
      messages: state.root.querySelector?.('.gw-gad-messages') || null,
      error: state.root.querySelector?.('.gw-gad-error') || null,
      composer: state.root.querySelector?.('.gw-gad-composer') || null,
      input: state.root.querySelector?.('.gw-gad-input') || null,
      send: state.root.querySelector?.('.gw-gad-send') || null,
      status: state.root.querySelector?.('.gw-gad-status') || null,
    };
  }

  function registerWithFloating(trigger) {
    const fd = global.FloatingDismissal;
    if (!fd || typeof fd.register !== 'function' || !state.root) return false;
    const opener = trigger || state.lastTrigger || null;
    try {
      fd.register(state.root, {
        kind: 'dialog',
        content: 'self',
        trigger: opener,
        // 浮层关闭时优先还焦 lastTrigger；若复用上一次鼠标打开记录的触发器，
        // F1/Alt+` 从页面控件打开后再关闭会错误跳回旧能量球，因此每次打开同步覆盖。
        lastTrigger: opener,
        close: closeDrawer,
        isOpen: element => Boolean(element && !element.hidden && element.classList?.contains('is-open')),
        dismiss: 'outside',
      });
      return true;
    } catch (_) {
      return false;
    }
  }

  function resolveTrigger(candidate) {
    if (isUsableElement(candidate) && !state.root?.contains?.(candidate)) return candidate;
    const active = document.activeElement;
    if (isUsableElement(active) && active !== document.body && !state.root?.contains?.(active)) return active;
    return findTopbarAgentOrb() || state.lastTrigger || null;
  }

  function syncOrbExpanded(expanded) {
    const orbs = document.querySelectorAll?.('.topbar-master-deck .launch-orb-btn') || [];
    orbs.forEach(orb => {
      if (!isTopbarAgentOrb(orb)) return;
      orb.setAttribute('aria-expanded', String(Boolean(expanded)));
      orb.classList?.toggle('is-active', Boolean(expanded));
      orb.classList?.toggle('gw-gad-orb-active', Boolean(expanded));
    });
  }

  // QIN-765 R1：把抽屉开合状态同步给同源内嵌工作区（资产库 iframe），
  // 供其决定是否拦截 Esc 与把外部指针事件转发回父页。
  function notifyEmbeddedFrames(open) {
    const frames = document.querySelectorAll?.('iframe#assetVaultFrame, iframe[data-gw-global-agent-frame]') || [];
    frames.forEach(frame => {
      try {
        const target = frame.contentWindow;
        if (!target || typeof target.postMessage !== 'function') return;
        target.postMessage({ type: 'gw:global-agent-state', open: Boolean(open) }, global.location?.origin || '*');
      } catch (_) {}
    });
  }

  function syncDraftFromStorage() {
    if (state.draft) return;
    const stored = storageGet(STORAGE_KEYS.draft);
    if (stored) state.draft = stored;
  }

  function renderCapsules() {
    const host = state.els.capsules;
    if (!host) return;
    while (host.firstChild) host.removeChild(host.firstChild);
    const snapshot = getSnapshotSafe();
    const capsules = buildCapsules(snapshot).filter(capsule => !state.removedKeys.has(capsule.key));
    if (!capsules.length) {
      host.hidden = true;
      return;
    }
    host.hidden = false;
    capsules.forEach(capsule => {
      const button = createEl('button', {
        className: 'gw-gad-capsule',
        attrs: {
          type: 'button',
          title: '点击临时摘除该上下文',
          'aria-label': `移除上下文：${capsule.label}`,
          'data-capsule-key': capsule.key,
        },
      });
      button.appendChild(createEl('span', { className: 'gw-gad-capsule-label', text: capsule.label }));
      button.appendChild(createEl('span', { className: 'gw-gad-capsule-x', text: '×', attrs: { 'aria-hidden': 'true' } }));
      host.appendChild(button);
    });
  }

  function safeNavigate(href) {
    if (!href) return;
    try {
      global.location.assign(href);
    } catch (_) {
      try {
        global.location.href = href;
      } catch (__) {}
    }
  }

  function dispatchHostEvent(name, detail) {
    try {
      const EventCtor = typeof global.CustomEvent === 'function' ? global.CustomEvent : null;
      if (EventCtor && typeof global.dispatchEvent === 'function') {
        global.dispatchEvent(new EventCtor(name, { detail }));
      }
    } catch (_) {}
  }

  function findPlanCard(planId) {
    for (let i = state.turns.length - 1; i >= 0; i -= 1) {
      const card = state.turns[i]?.planCard;
      if (card && card.plan_id === planId) return card;
    }
    return null;
  }

  async function refreshPlanStatus(planId) {
    const card = findPlanCard(planId);
    if (!card) return null;
    try {
      const response = await (global.GW?.apiFetch || global.fetch)(`/api/agent/global/plans/${encodeURIComponent(planId)}`, {
        method: 'GET',
        credentials: 'same-origin',
      });
      if (!response.ok) return null;
      const parsed = await response.json();
      if (parsed && typeof parsed === 'object') {
        Object.assign(card, parsed);
        renderMessages();
        return card;
      }
    } catch (_) {}
    return null;
  }

  async function confirmPlan(planId, options = {}) {
    const card = findPlanCard(planId);
    if (!card) return false;
    if (state.inflightPlans.has(planId)) return false;
    const retry = Boolean(options.retry);
    if (card.status !== 'pending' && !(retry && card.status === 'failed')) {
      return false;
    }

    state.inflightPlans.add(planId);
    card.status = 'executing';
    card.error_message = '';
    card.error_code = '';
    renderMessages();

    const body = {};
    if (retry) body.retry = true;
    if (Number.isInteger(options.expectedVersion)) body.expected_version = options.expectedVersion;

    try {
      const response = await (global.GW?.apiFetch || global.fetch)(`/api/agent/global/plans/${encodeURIComponent(planId)}/confirm`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      let parsed = null;
      try {
        parsed = await response.json();
      } catch (_) {
        parsed = null;
      }
      if (!response.ok) {
        const detail = parsed && typeof parsed === 'object' ? parsed.detail : null;
        const code = detail && typeof detail === 'object' ? String(detail.code || '') : '';
        const msg = (detail && typeof detail === 'object' && detail.message)
          || (typeof detail === 'string' ? detail : '')
          || `计划确认执行失败（HTTP ${response.status}）`;
        if (code === 'PLAN_CANCELLED') card.status = 'cancelled';
        else if (code === 'PLAN_EXPIRED') card.status = 'expired';
        else card.status = 'failed';
        card.error_code = code || `HTTP_${response.status}`;
        card.error_message = msg;
        renderMessages();
        return false;
      }
      Object.assign(card, parsed || {});
      card.status = String(parsed?.status || 'executed');
      card.error_code = '';
      card.error_message = '';
      renderMessages();
      dispatchHostEvent(PLAN_EXECUTED_EVENT, {
        plan_id: card.plan_id,
        tool_name: card.tool_name,
        action_kind: card.action_kind,
        receipt: card.receipt || null,
        refresh_scope: card.receipt?.refresh_scope || card.target_summary?.scope || 'workbench',
        affected_ids: card.receipt?.affected_ids || card.target_summary?.asset_ids || [],
        project_id: card.receipt?.project_id || card.target_summary?.project_id || null,
        episode_id: card.receipt?.episode_id || card.target_summary?.episode_id || null,
      });
      return true;
    } catch (error) {
      card.status = 'failed';
      card.error_code = 'NETWORK_ERROR';
      card.error_message = `确认执行失败：${error?.message || '网络异常或服务不可用'}`;
      renderMessages();
      return false;
    } finally {
      state.inflightPlans.delete(planId);
      renderMessages();
    }
  }

  async function cancelPlan(planId, options = {}) {
    const card = findPlanCard(planId);
    if (!card) return false;
    if (state.inflightPlans.has(planId)) return false;
    if (card.status !== 'pending' && card.status !== 'failed') return false;

    state.inflightPlans.add(planId);
    renderMessages();
    try {
      const response = await (global.GW?.apiFetch || global.fetch)(`/api/agent/global/plans/${encodeURIComponent(planId)}/cancel`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: String(options.reason || '用户点击取消') }),
      });
      let parsed = null;
      try {
        parsed = await response.json();
      } catch (_) {
        parsed = null;
      }
      if (!response.ok) {
        const detail = parsed && typeof parsed === 'object' ? parsed.detail : null;
        card.error_code = (detail && typeof detail === 'object' && detail.code) || `HTTP_${response.status}`;
        card.error_message = (detail && typeof detail === 'object' && detail.message)
          || `取消计划失败（HTTP ${response.status}）`;
        renderMessages();
        return false;
      }
      Object.assign(card, parsed || {});
      card.status = 'cancelled';
      card.error_code = '';
      card.error_message = '';
      renderMessages();
      return true;
    } catch (error) {
      card.error_code = 'NETWORK_ERROR';
      card.error_message = `取消计划失败：${error?.message || '网络异常'}`;
      renderMessages();
      return false;
    } finally {
      state.inflightPlans.delete(planId);
      renderMessages();
    }
  }

  function renderResultCard(card) {
    const wrap = createEl('section', {
      className: 'gw-gad-result-card',
      attrs: { 'data-result-card-id': String(card.card_id || ''), 'data-tool-name': String(card.tool_name || '') },
    });
    const head = createEl('div', { className: 'gw-gad-card-head' });
    head.appendChild(createEl('span', { className: 'gw-gad-card-title', text: card.title || '只读结果卡' }));
    wrap.appendChild(head);
    if (card.summary) {
      wrap.appendChild(createEl('div', { className: 'gw-gad-card-summary', text: card.summary }));
    }
    if (Array.isArray(card.items) && card.items.length) {
      const list = createEl('ul', { className: 'gw-gad-card-items' });
      card.items.forEach(item => {
        const li = createEl('li', { className: 'gw-gad-card-item' });
        li.appendChild(createEl('span', { text: item?.label || item?.id || '' }));
        if (item?.meta) li.appendChild(createEl('small', { text: item.meta }));
        list.appendChild(li);
      });
      wrap.appendChild(list);
    }
    if (Array.isArray(card.actions) && card.actions.length) {
      const actions = createEl('div', { className: 'gw-gad-card-actions' });
      card.actions.forEach(action => {
        const btn = createEl('button', {
          className: 'gw-gad-card-btn',
          text: action?.label || '查看',
          attrs: {
            type: 'button',
            'data-action-type': String(action?.action_type || 'navigate'),
            'data-action-href': String(action?.href || ''),
          },
        });
        btn.addEventListener('click', () => {
          if (action?.action_type === 'preview') {
            dispatchHostEvent(RESULT_PREVIEW_EVENT, action);
          } else if (action?.href) {
            safeNavigate(action.href);
          }
        });
        actions.appendChild(btn);
      });
      wrap.appendChild(actions);
    }
    return wrap;
  }

  function renderPlanCard(card) {
    const statusKey = String(card.status || 'pending');
    const busy = state.inflightPlans.has(card.plan_id) || statusKey === 'executing';
    const wrap = createEl('section', {
      className: 'gw-gad-plan-card',
      attrs: {
        'data-plan-id': String(card.plan_id || ''),
        'data-plan-status': statusKey,
        'data-action-kind': String(card.action_kind || 'write'),
      },
    });
    const head = createEl('div', { className: 'gw-gad-card-head' });
    const kindText = ACTION_KIND_LABELS[card.action_kind] || '受控写入';
    head.appendChild(createEl('span', { className: 'gw-gad-card-title', text: `确认计划卡 · ${kindText}` }));
    head.appendChild(createEl('span', {
      className: 'gw-gad-plan-badge',
      text: PLAN_STATUS_LABELS[statusKey] || statusKey,
      attrs: { 'data-plan-status': statusKey },
    }));
    wrap.appendChild(head);
    wrap.appendChild(createEl('div', { className: 'gw-gad-plan-summary', text: card.summary || '' }));

    const meta = createEl('div', { className: 'gw-gad-plan-meta' });
    meta.appendChild(createEl('span', { text: `计划编号：${card.plan_id}` }));
    meta.appendChild(createEl('span', { text: `受影响对象：${Number(card.affected_count || 0)} 项` }));
    if (card.target_version !== null && card.target_version !== undefined) {
      meta.appendChild(createEl('span', { text: `目标版本：v${card.target_version}` }));
    }
    meta.appendChild(createEl('span', { text: `预估模型调用：${Number(card.estimated_model_calls || 0)} 次` }));
    wrap.appendChild(meta);

    if (card.error_message) {
      wrap.appendChild(createEl('div', {
        className: 'gw-gad-plan-error',
        text: card.error_code ? `${card.error_message}（${card.error_code}）` : card.error_message,
        attrs: { role: 'alert' },
      }));
    }

    if (statusKey === 'executed' && card.receipt) {
      const receiptBox = createEl('div', { className: 'gw-gad-plan-receipt' });
      receiptBox.appendChild(createEl('span', {
        text: card.receipt.summary || `计划 ${card.plan_id} 已执行完成`,
      }));
      const traceHref = card.receipt.trace_href || card.payload?.trace_href;
      if (traceHref) {
        const traceLink = createEl('a', {
          className: 'gw-gad-plan-trace',
          text: '查看执行结果与回溯链接',
          attrs: { href: String(traceHref) },
        });
        receiptBox.appendChild(traceLink);
      }
      wrap.appendChild(receiptBox);
    }

    const actions = createEl('div', { className: 'gw-gad-plan-actions' });
    const confirmBtn = createEl('button', {
      className: 'gw-gad-plan-confirm',
      text: statusKey === 'executing' ? '执行中…' : '确认执行',
      attrs: { type: 'button', 'data-plan-action': 'confirm' },
    });
    confirmBtn.disabled = busy || statusKey !== 'pending';
    confirmBtn.addEventListener('click', () => {
      confirmPlan(card.plan_id);
    });
    actions.appendChild(confirmBtn);

    const cancelBtn = createEl('button', {
      className: 'gw-gad-plan-cancel',
      text: '取消',
      attrs: { type: 'button', 'data-plan-action': 'cancel' },
    });
    cancelBtn.disabled = busy || (statusKey !== 'pending' && statusKey !== 'failed');
    cancelBtn.addEventListener('click', () => {
      cancelPlan(card.plan_id);
    });
    actions.appendChild(cancelBtn);

    if (statusKey === 'failed') {
      const retryBtn = createEl('button', {
        className: 'gw-gad-plan-retry',
        text: '安全重试',
        attrs: { type: 'button', 'data-plan-action': 'retry' },
      });
      retryBtn.disabled = busy;
      retryBtn.addEventListener('click', () => {
        confirmPlan(card.plan_id, { retry: true });
      });
      actions.appendChild(retryBtn);
    }

    wrap.appendChild(actions);
    return wrap;
  }

  function renderMessages() {
    const host = state.els.messages;
    if (!host) return;
    while (host.firstChild) host.removeChild(host.firstChild);
    const ordered = [...state.turns].sort((left, right) => left.seq - right.seq || left.order - right.order);
    ordered.forEach(turn => {
      const node = createEl('div', {
        className: `gw-gad-msg gw-gad-msg--${turn.role}`,
        attrs: { 'data-turn-seq': String(turn.seq), 'data-status': turn.status || 'done' },
      });
      const text = turn.text || (turn.status === 'pending' ? '正在思考…' : '');
      node.appendChild(createEl('div', { className: 'gw-gad-msg-body', text }));
      const hasResultCards = Array.isArray(turn.resultCards) && turn.resultCards.length > 0;
      const hasPlanCard = Boolean(turn.planCard && typeof turn.planCard === 'object');
      if (hasResultCards || hasPlanCard) {
        const cardsWrap = createEl('div', { className: 'gw-gad-cards' });
        if (hasResultCards) {
          turn.resultCards.forEach(card => cardsWrap.appendChild(renderResultCard(card)));
        }
        if (hasPlanCard) {
          cardsWrap.appendChild(renderPlanCard(turn.planCard));
        }
        node.appendChild(cardsWrap);
      }
      host.appendChild(node);
    });
    try {
      host.scrollTop = host.scrollHeight || 0;
    } catch (_) {}
  }

  function renderError(message) {
    const node = state.els.error;
    if (!node) return;
    if (message) {
      node.textContent = String(message);
      node.hidden = false;
      node.setAttribute('data-state', 'error');
    } else {
      node.textContent = '';
      node.hidden = true;
      node.removeAttribute?.('data-state');
    }
  }

  function renderSendingState() {
    const { send, status } = state.els;
    if (send) {
      send.disabled = Boolean(state.sending);
      send.setAttribute('aria-disabled', String(Boolean(state.sending)));
    }
    if (status) {
      if (state.sending) {
        status.hidden = false;
        status.textContent = '正在思考，请稍候…';
      } else {
        status.hidden = true;
        status.textContent = '';
      }
    }
  }

  function restoreDraft(sentText) {
    const input = state.els.input;
    if (!input) return;
    if (!input.value) {
      input.value = sentText;
      state.draft = sentText;
      storageSet(STORAGE_KEYS.draft, sentText);
    }
  }

  function pushTurn(role, text, status, seq) {
    const turn = {
      seq,
      role,
      text,
      status,
      order: state.turns.length,
    };
    state.turns.push(turn);
    return turn;
  }

  function open(options = {}) {
    ensureRoot();
    if (state.open) return true;
    const trigger = resolveTrigger(options.trigger);
    if (trigger) state.lastTrigger = trigger;
    state.open = true;
    state.generation += 1;
    const { root } = state;
    root.hidden = false;
    root.classList.add('is-open');
    root.setAttribute('aria-hidden', 'false');
    syncOrbExpanded(true);
    notifyEmbeddedFrames(true);
    registerWithFloating(trigger || state.lastTrigger);
    syncDraftFromStorage();
    if (state.els.input && state.draft && !state.els.input.value) {
      state.els.input.value = state.draft;
    }
    renderCapsules();
    renderMessages();
    renderError('');
    renderSendingState();
    try {
      state.els.input?.focus?.({ preventScroll: true });
    } catch (_) {
      try {
        state.els.input?.focus?.();
      } catch (__) {}
    }
    // floating-dismissal 会在触发器点击后于下一帧聚焦浮层首个可聚焦控件；
    // 本抽屉要求默认落到输入框，因此在下一帧再确认一次（仅抽屉仍打开时）。
    if (typeof global.requestAnimationFrame === 'function') {
      try {
        global.requestAnimationFrame(() => {
          if (!state.open || !state.els.input) return;
          try {
            state.els.input.focus({ preventScroll: true });
          } catch (_) {}
        });
      } catch (_) {}
    }
    return true;
  }

  function closeDrawer() {
    if (!state.open) return true;
    state.generation += 1;
    if (state.abortController) {
      try {
        state.abortController.abort();
      } catch (_) {}
      state.abortController = null;
    }
    state.sending = false;
    state.turns.forEach(turn => {
      if (turn.status === 'pending') {
        turn.status = 'aborted';
        if (!turn.text) turn.text = '（已取消）';
      }
    });
    state.open = false;
    if (state.root) {
      state.root.classList.remove('is-open');
      state.root.hidden = true;
      state.root.setAttribute('aria-hidden', 'true');
    }
    syncOrbExpanded(false);
    notifyEmbeddedFrames(false);
    renderMessages();
    renderSendingState();
    return true;
  }

  function close() {
    if (!state.open) return true;
    const fd = global.FloatingDismissal;
    if (fd && typeof fd.closeSurface === 'function' && state.root) {
      const closed = fd.closeSurface(state.root);
      if (closed || !state.open) return true;
    }
    return closeDrawer();
  }

  function toggle(options = {}) {
    if (state.open) return close();
    return open(options);
  }

  async function sendMessage() {
    if (state.sending) return false;
    ensureRoot();
    const input = state.els.input;
    const text = String(input?.value || '').trim();
    if (!text) return false;
    const snapshot = getSnapshotSafe();
    const visible = buildCapsules(snapshot).filter(capsule => !state.removedKeys.has(capsule.key));
    const visibleKeys = new Set(visible.map(capsule => capsule.key));
    const payload = buildContextPayload(snapshot, visibleKeys);
    const systemPrompt = buildSystemPrompt(payload, [...state.turns]);
    const generation = state.generation;
    state.turnSeq += 1;
    const seq = state.turnSeq;
    pushTurn('user', text, 'done', seq);
    const assistantTurn = pushTurn('assistant', '', 'pending', seq);
    state.sending = true;
    state.draft = '';
    if (input) input.value = '';
    storageSet(STORAGE_KEYS.draft, '');
    renderError('');
    renderMessages();
    renderSendingState();

    const controller = typeof global.AbortController === 'function' ? new global.AbortController() : null;
    state.abortController = controller;
    const requestBody = {
      message: text,
      stream: false,
      session_id: ensureSessionId(),
      context: payload,
    };
    if (systemPrompt) requestBody.system_prompt = systemPrompt;

    try {
      const response = await (global.GW?.apiFetch || global.fetch)(CHAT_ENDPOINT, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
        signal: controller ? controller.signal : undefined,
      });
      if (generation !== state.generation || (controller && controller.signal?.aborted)) return false;
      let parsed = null;
      try {
        parsed = await response.json();
      } catch (_) {
        parsed = null;
      }
      if (generation !== state.generation || (controller && controller.signal?.aborted)) return false;
      if (!response.ok) {
        const detail = parsed && typeof parsed === 'object' ? parsed.detail : null;
        const code = detail && typeof detail === 'object' ? String(detail.code || '') : '';
        const rawMessage = (detail && typeof detail === 'object' && detail.message)
          || (typeof detail === 'string' ? detail : '')
          || `智能体请求失败（HTTP ${response.status}）`;
        const message = code ? `${rawMessage}（${code}）` : rawMessage;
        assistantTurn.status = 'error';
        assistantTurn.text = message;
        renderError(message);
        restoreDraft(text);
        renderMessages();
        return false;
      }
      const reply = parsed && typeof parsed.reply === 'string' ? parsed.reply : '';
      assistantTurn.status = 'done';
      assistantTurn.text = reply || '（智能体未返回文本）';
      assistantTurn.persona = parsed && typeof parsed.persona === 'object' ? parsed.persona : null;
      assistantTurn.resultCards = Array.isArray(parsed?.result_cards) ? parsed.result_cards : [];
      assistantTurn.planCard = parsed && parsed.plan_card && typeof parsed.plan_card === 'object'
        ? { ...parsed.plan_card }
        : null;
      state.removedKeys.clear();
      renderCapsules();
      renderMessages();
      return true;
    } catch (error) {
      if (generation !== state.generation || (controller && controller.signal?.aborted) || error?.name === 'AbortError') {
        return false;
      }
      const message = `智能体请求失败：${error?.message || '网络异常或服务不可用'}`;
      assistantTurn.status = 'error';
      assistantTurn.text = message;
      renderError(message);
      restoreDraft(text);
      renderMessages();
      return false;
    } finally {
      if (generation === state.generation) {
        state.sending = false;
        if (state.abortController === controller) state.abortController = null;
        renderSendingState();
      }
    }
  }

  function expandToFullPage() {
    const sessionId = ensureSessionId();
    const snapshot = getSnapshotSafe();
    let href = `${AGENTS_PAGE_URL}?session_id=${encodeURIComponent(sessionId)}`;
    if (snapshot?.projectId) href += `&project_id=${encodeURIComponent(snapshot.projectId)}`;
    try {
      global.location.assign(href);
    } catch (_) {
      try {
        global.location.href = href;
      } catch (__) {}
    }
    return href;
  }

  const planRefreshHandlers = new Map();

  function registerPlanRefreshHandler(scope, fn) {
    const key = String(scope || '*').trim() || '*';
    if (typeof fn !== 'function') return () => {};
    if (!planRefreshHandlers.has(key)) planRefreshHandlers.set(key, new Set());
    const set = planRefreshHandlers.get(key);
    set.add(fn);
    return () => {
      set.delete(fn);
    };
  }

  function handlePlanExecutedRefresh(event) {
    const detail = event && typeof event === 'object' && event.detail ? event.detail : {};
    const scope = String(detail.refresh_scope || 'workbench');
    const toolName = String(detail.tool_name || '');
    const isAssetsScope = scope === 'assets' || toolName.startsWith('asset_');
    const isProductionScope =
      scope === 'production' || toolName.startsWith('episode_') || toolName.startsWith('i2v_');
    const isSettingsScope = scope === 'settings' || toolName === 'settings_update_plan';

    // 1. 立即同步抽屉上下文胶囊（刷新版本号/选中态）
    try {
      if (state.open && typeof renderCapsules === 'function') renderCapsules();
    } catch (_) {}

    // 2. 触发显式注册的域刷新回调
    for (const key of [scope, '*']) {
      const set = planRefreshHandlers.get(key);
      if (!set) continue;
      for (const fn of [...set]) {
        try {
          fn(detail);
        } catch (_) {}
      }
    }

    const hostDoc = global.document;
    const origin = global.location?.origin;
    const validOrigin = origin && origin !== 'null' ? origin : '*';
    const frames =
      typeof hostDoc?.querySelectorAll === 'function' ? [...hostDoc.querySelectorAll('iframe')] : [];

    // 3. 资产域真实刷新：向当前窗口与同源 iframe 派发 asset-manager.js 已监听的 `asset-refresh` 消息
    if (isAssetsScope) {
      try {
        if (typeof global.postMessage === 'function') {
          global.postMessage(
            { type: 'asset-refresh', source: 'global-agent-drawer', detail },
            validOrigin
          );
        }
      } catch (_) {}
      for (const frame of frames) {
        try {
          if (frame?.contentWindow && typeof frame.contentWindow.postMessage === 'function') {
            frame.contentWindow.postMessage(
              { type: 'asset-refresh', source: 'global-agent-drawer', detail },
              validOrigin
            );
          }
        } catch (_) {}
      }
    }

    // 4. 制片域真实刷新：调用 production-controller.js 导出的 WorkbenchProduction.reloadBus()
    if (isProductionScope) {
      try {
        if (typeof global.WorkbenchProduction?.reloadBus === 'function') {
          void global.WorkbenchProduction.reloadBus();
        }
      } catch (_) {}
      for (const frame of frames) {
        try {
          if (typeof frame?.contentWindow?.WorkbenchProduction?.reloadBus === 'function') {
            void frame.contentWindow.WorkbenchProduction.reloadBus();
          }
        } catch (_) {}
      }
    }

    // 5. 设置域真实刷新：复用 settings.js 已绑定的 [data-section] 点击重拉机制（刷新调用上限与输出预算）
    if (isSettingsScope) {
      const triggerSettingsReload = targetDoc => {
        if (!targetDoc || typeof targetDoc.querySelector !== 'function') return false;
        const btn =
          targetDoc.querySelector('[data-section="general"].active') ||
          targetDoc.querySelector('[data-section].active') ||
          targetDoc.querySelector('[data-section="general"]');
        if (btn && typeof btn.click === 'function') {
          btn.click();
          return true;
        }
        return false;
      };
      try {
        triggerSettingsReload(hostDoc);
      } catch (_) {}
      for (const frame of frames) {
        try {
          if (frame?.contentDocument) triggerSettingsReload(frame.contentDocument);
        } catch (_) {}
      }
    }

    // 6. 同步向同源嵌入 iframe 广播计划完成事件
    for (const frame of frames) {
      try {
        if (frame?.contentWindow && typeof frame.contentWindow.postMessage === 'function') {
          frame.contentWindow.postMessage({ type: PLAN_EXECUTED_EVENT, detail }, validOrigin);
        }
      } catch (_) {}
    }
  }

  try {
    global.addEventListener?.(PLAN_EXECUTED_EVENT, handlePlanExecutedRefresh);
  } catch (_) {}

  const api = Object.freeze({
    STORAGE_KEYS,
    CHAT_ENDPOINT,
    AGENTS_PAGE_URL,
    PLAN_EXECUTED_EVENT,
    RESULT_PREVIEW_EVENT,
    registerPlanRefreshHandler,
    open,
    close,
    toggle,
    isOpen: () => Boolean(state.open),
    sendMessage,
    refreshPlanStatus,
    confirmPlan,
    cancelPlan,
    expandToFullPage,
    getSnapshotSafe,
    buildCapsules,
    getState: () => ({
      open: state.open,
      sending: state.sending,
      sessionId: state.sessionId,
      draft: state.draft,
      turns: state.turns.map(turn => ({
        ...turn,
        resultCards: Array.isArray(turn.resultCards) ? turn.resultCards.map(c => ({ ...c })) : [],
        planCard: turn.planCard ? { ...turn.planCard } : null,
      })),
      removedKeys: [...state.removedKeys],
      inflightPlans: [...state.inflightPlans],
    }),
    resetForTests() {
      if (state.abortController) {
        try {
          state.abortController.abort();
        } catch (_) {}
      }
      state.open = false;
      state.sending = false;
      state.generation = 0;
      state.turnSeq = 0;
      state.turns = [];
      state.removedKeys = new Set();
      state.inflightPlans = new Set();
      planRefreshHandlers.clear();
      state.draft = '';
      state.sessionId = '';
      state.lastTrigger = null;
      state.abortController = null;
      state.globalBound = false;
      state.root?.remove?.();
      state.root = null;
      state.els = {};
    },
  });

  global.GlobalAgentDrawer = api;
})(window, document);
