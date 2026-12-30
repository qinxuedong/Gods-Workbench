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

/** 项目中心共享工具 */
(function (global) {
  'use strict';
  const gw = (global.GW = global.GW || {});
  const registry = (gw._projectsModules = gw._projectsModules || {});

  // 统一「无后端时显式降级」工具（复用 window.GWDegradation；页面已先加载该脚本）。
  const degradationApi = () => window.GWDegradation || null;

  const degradationMessage = (kind, status) => {
    const api = degradationApi();
    if (api) {
      if (kind === 'not_integrated') return `${api.NOT_INTEGRATED_MESSAGE}（HTTP ${status}）`;
      if (kind === 'service_unavailable') return `${api.SERVICE_UNAVAILABLE_MESSAGE}（HTTP ${status}）`;
    }
    if (kind === 'not_integrated') return `该功能尚未接入后端（未纳入当前切片）（HTTP ${status}）`;
    if (kind === 'service_unavailable') return `后端服务暂时不可用，请稍后重试（HTTP ${status}）`;
    return `请求失败（HTTP ${status}）`;
  };

  async function classifyFetchFailure(res) {
    let data = null;
    try { data = await res.json(); } catch (_) { data = null; }
    const api = degradationApi();
    if (api && typeof api.classifyResponse === 'function') {
      const verdict = api.classifyResponse(res, data);
      return { kind: verdict.kind, status: verdict.status, message: verdict.message, detail: data };
    }
    const detailValue = data ? data.detail : undefined;
    const isEnvelope = Boolean(detailValue) && typeof detailValue === 'object';
    const isDefaultText = typeof detailValue === 'string' && /^(not found|not implemented)$/i.test(detailValue.trim());
    let kind = 'error';
    if (res.status === 503) kind = 'service_unavailable';
    else if ([404, 501].indexOf(res.status) !== -1 && !isEnvelope && !(typeof detailValue === 'string' && detailValue.trim() && !isDefaultText)) kind = 'not_integrated';
    return { kind: kind, status: res.status, message: degradationMessage(kind, res.status), detail: data };
  }

  // 提取服务端响应或异常中的中文可理解错误文本，支持标准错误包、字符串与状态码语义
  function extractErrorMessage(error, res) {
    if (error) {
      if (typeof error.detail === 'string' && error.detail.trim()) {
        return error.detail.trim();
      }
      if (error.detail && typeof error.detail === 'object') {
        if (Array.isArray(error.detail)) {
          const msgs = error.detail.map(item => item.msg || item.type).filter(Boolean);
          if (msgs.length) return msgs.join('；');
        } else if (typeof error.detail.message === 'string' && error.detail.message.trim()) {
          return error.detail.message.trim();
        }
      }
      if (typeof error.message === 'string' && error.message.trim()) {
        return error.message.trim();
      }
    }
    const api = degradationApi();
    if (res) {
      if (res.status === 403) {
        return (api?.FORBIDDEN_MESSAGE || '权限不足，已切换为只读模式') + '（HTTP 403）';
      }
      if (res.status === 409) {
        return (api?.CONFLICT_MESSAGE || '版本冲突，请刷新并解决并发差异后重试') + '（HTTP 409）';
      }
      return `项目排期保存失败（HTTP ${res.status}）`;
    }
    return '项目排期保存失败';
  }

  function degradationNoticeHtml(degradation, extraHint) {
    const api = degradationApi();
    const hint = extraHint ? `<div class="mt-1 gw-type-body-sm text-slate-500">${escHtml(extraHint)}</div>` : '';
    if (api && typeof api.noticeHtml === 'function') {
      return api.noticeHtml(degradation.kind, degradation.message) + hint;
    }
    return `<div class="bay-inset p-4 rounded-xl border border-white/10 text-center gw-type-body-sm font-mono text-slate-400" role="status" data-gw-degradation="${escHtml(degradation.kind)}"><span class="block">${escHtml(degradation.message)}</span>${hint}</div>`;
  }

  // HTML 转义（页面渲染占位文案时使用；幂等，不改变已有渲染路径）。
  function escHtml(value) {
    return String(value === undefined || value === null ? '' : value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // 立项能力状态位：只按真实创建结果写，绝不断言未验证的端点存在性。
  function setDispatchStatus(kind, detail) {
    const label = document.getElementById('projectDispatchStatus');
    const led = document.getElementById('projectDispatchLed');
    if (!label) return;
    const map = {
      ok: { text: '已接入', cls: 'gw-type-body-sm font-mono text-emerald-400', led: 'w-1.5 h-1.5 rounded-full bg-emerald-400 mr-1' },
      not_integrated: { text: '未接入', cls: 'gw-type-body-sm font-mono text-amber-300', led: 'w-1.5 h-1.5 rounded-full bg-amber-400 mr-1 animate-pulse' },
      service_unavailable: { text: '暂不可用', cls: 'gw-type-body-sm font-mono text-amber-300', led: 'w-1.5 h-1.5 rounded-full bg-amber-400 mr-1 animate-pulse' }
    };
    const view = map[kind] || { text: '待命', cls: 'gw-type-body-sm font-mono text-slate-400', led: 'w-1.5 h-1.5 rounded-full bg-slate-500 mr-1' };
    label.className = view.cls;
    label.textContent = view.text;
    if (detail) label.title = detail;
    if (kind) label.setAttribute('data-gw-degradation', kind);
    else label.removeAttribute('data-gw-degradation');
    if (led) led.className = view.led;
  }

  const esc = str => String(str ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  // 原始项目日期路由使用毫秒时间戳；datetime-local 不带时区，按本地时间转换。
  const dateInputTimestamp = value => {
    const text = String(value || '').trim();
    if (!text) return null;
    const numeric = Number(text);
    if (Number.isFinite(numeric) && numeric > 0) return numeric;
    const timestamp = new Date(text).getTime();
    return Number.isFinite(timestamp) ? timestamp : null;
  };
  const dateInputValue = value => {
    const timestamp = Number(value || 0);
    if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
    const date = new Date(timestamp < 1e12 ? timestamp * 1000 : timestamp);
    if (Number.isNaN(date.getTime())) return '';
    const pad = number => String(number).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  };

  const formatTime = ts => {
    if (!ts) return '近期';
    const date = new Date(typeof ts === 'number' ? (ts < 1e12 ? ts * 1000 : ts) : ts);
    return isNaN(date.getTime()) ? '近期' : date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
  };

  // 顶栏中心统一信息播报（保留 showToast 导出契约）
  function showToast(message, type = 'info') {
    const text = (typeof message === 'object' && message !== null)
      ? (message.message || message.detail || JSON.stringify(message))
      : String(message ?? '');
    const tone = type === 'success'
      ? 'success'
      : (type === 'warning' ? 'warning' : ((type === 'danger' || type === 'error') ? 'danger' : 'info'));
    const bus = window.GWTopbarStatus;
    if (bus && typeof bus.announce === 'function' && (typeof bus.snapshot !== 'function' || bus.snapshot() !== null)) {
      bus.announce(text, { phase: 'done', tone, durationMs: 3600 });
    }
  }

  function getProjectTypeMeta(type) {
    switch (type) {
      case 'film':
        return { label: '院线长片', colorClass: 'text-amber-400', iconName: 'clapperboard' };
      case 'series':
        return { label: '连续短剧', colorClass: 'text-cyan-400', iconName: 'tv' };
      case 'other':
      default:
        return { label: '概念PV', colorClass: 'text-emerald-400', iconName: 'sparkles' };
    }
  }

  // 数值解析（显式降级，安全关键）：
  // 旧实现多处使用 `p.progress || 10` / `Number(p.progress) || 60` / `p.scenes || 24`：
  // `0 || 10 === 10` 会把真实的 0 进度 / 0 场景数改写成伪造值。
  // 现在：仅当字段存在且为有限数时返回数值；否则返回 null，由调用方显式降级。
  function rawNumber(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function sanitizePreviewProjectDirName(name) {
    const raw = String(name || '').normalize('NFC');
    let cleaned = raw
      .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_')
      .replace(/\s+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^[ ._-]+|[ ._-]+$/g, '');
    if (!cleaned) cleaned = 'project';
    const stem = cleaned.split('.')[0].toUpperCase();
    const reserved = new Set([
      'CON', 'PRN', 'AUX', 'NUL',
      'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
      'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9'
    ]);
    if (reserved.has(cleaned.toUpperCase()) || reserved.has(stem)) {
      cleaned = `project_${cleaned}`;
    }
    if (cleaned.length > 48) {
      cleaned = cleaned.slice(0, 48).replace(/[ ._-]+$/g, '');
    }
    return `${cleaned || 'project'}__<short_id>`;
  }

  function joinDisplayPath(base, leaf) {
    const cleanBase = String(base || '').replace(/[\\/]+$/, '');
    if (!cleanBase) return String(leaf || '');
    const sep = cleanBase.includes('\\') && !cleanBase.includes('/') ? '\\' : '/';
    return `${cleanBase}${sep}${leaf}`;
  }

  let boundState = null;
  function bindState(nextState) {
    boundState = nextState || null;
  }

  function resolveProjectWorkspaceDisplay(project, stateRef) {
    const mode = project && project.workspace_mode ? String(project.workspace_mode) : null;
    const rawDir = project && typeof project.workspace_dir === 'string' ? project.workspace_dir.trim() : '';
    const effectiveState = stateRef || boundState;
    const effectiveRoot = effectiveState && effectiveState.projectsRootSnapshot && (
      effectiveState.projectsRootSnapshot.effective_projects_root || effectiveState.projectsRootSnapshot.default_projects_root
    );
    if (mode === 'custom' && rawDir) {
      return {
        mode: 'custom',
        fullPath: rawDir,
        shortText: rawDir,
        title: `自定义项目目录（已冻结）：${rawDir}`
      };
    }
    if (rawDir) {
      const fullPath = effectiveRoot ? joinDisplayPath(effectiveRoot, rawDir) : `ProjectsRoot/${rawDir}`;
      return {
        mode: 'default',
        fullPath,
        shortText: rawDir,
        title: `默认项目根子目录锚点（已冻结）：${rawDir}（按当前项目根拼接预览：${fullPath}；若已切换项目根，需以创建时目录为准）`
      };
    }
    return {
      mode: 'legacy',
      fullPath: effectiveRoot ? `${effectiveRoot}（按项目名动态回落）` : '继承默认项目根路径',
      shortText: '默认项目根',
      title: '老项目兼容：按默认项目根路径动态回落'
    };
  }


  function assetScaleMeta(project) {
    const count = rawNumber(project && project.asset_count);
    if (count !== null && count >= 0) {
      return {
        text: `${Math.trunc(count)} 项`,
        cls: 'gw-type-body-sm font-mono font-bold text-cyan-300 leading-tight whitespace-nowrap truncate',
        degradation: null,
        title: '本项目已关联资产数'
      };
    }
    const degradeKind = (project && project.asset_count_degradation === 'service_unavailable')
      ? 'service_unavailable'
      : 'not_integrated';
    return {
      text: degradeKind === 'service_unavailable' ? '暂不可用' : '未接入',
      cls: 'gw-type-body-sm font-mono font-bold text-slate-500 leading-tight whitespace-nowrap truncate',
      degradation: degradeKind,
      title: degradeKind === 'service_unavailable'
        ? '本项目已关联资产数（数据源暂不可用）'
        : '本项目已关联资产数（数据源未接入）'
    };
  }

  function progressMeta(project) {
    const value = rawNumber(project && project.progress);
    return value === null
      ? { value: null, degraded: true,
          html: '<span data-gw-degradation="not_integrated" title="后端未返回该项目的 progress 字段，本页不伪造进度">未接入</span>' }
      : { value: Math.max(0, Math.min(100, value)), degraded: false, html: `<span>${Math.max(0, Math.min(100, value))}%</span>` };
  }
  function getProjectStage(p) {
    if (p.stage) return p.stage;
    const progress = p.progress || 0;
    if (progress < 25) return 'planning';
    if (progress < 50) return 'storyboard';
    if (progress < 85) return 'production';
    return 'review';
  }

  // 3. 过滤数据

  function formatCleanupBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  registry.shared = { bindState, degradationApi, degradationMessage, classifyFetchFailure, extractErrorMessage, degradationNoticeHtml, escHtml, setDispatchStatus, esc, dateInputTimestamp, dateInputValue, formatTime, showToast, getProjectTypeMeta, rawNumber, sanitizePreviewProjectDirName, joinDisplayPath, resolveProjectWorkspaceDisplay, assetScaleMeta, progressMeta, getProjectStage, formatCleanupBytes };
})(window);
