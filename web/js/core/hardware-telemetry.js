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
 * Gods Workbench - 拟物硬件遥测与交互驱动核心 (Hardware Telemetry & Deck Controller)
 * Version: 2.4.0-PRO
 */

(function(window) {
  'use strict';

  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

  // 所有受保护读请求共用这一道认证闸门；认证状态未知或未登录时不发业务请求。
  const authGate = window.GWAuthGate = window.GWAuthGate || {
    loaded: false,
    authenticated: false,
    status: 0,
    revision: 0,
    paused: new Set(),
    canRead: function(endpoint) { return this.isAuthenticated() && !this.paused.has(endpoint); },
    wait: function() {
      if (this.isAuthenticated()) return Promise.resolve(true);
      return HardwareDeck.syncAuth().then(() => this.isAuthenticated());
    },
    isAuthenticated: function() { return this.loaded && this.authenticated === true; },
    invalidate: function(status = 401, requestRevision = this.revision, endpoint = '') {
      // 业务 401 仅触发一次身份复核；旧请求不能覆盖新登录，复核不广播恢复以免401循环。
      if (requestRevision !== this.revision) return;
      if (endpoint) this.paused.add(endpoint);
      if (this.inFlight) return;
      return HardwareDeck.syncAuth({quiet: true});
    }

  };

  const HardwareDeck = {
    // 1. Clock Engine
    clockTimer: null,
    initClock: function(elementId = 'masterDeckClock') {
      if (this.clockTimer) {
        clearInterval(this.clockTimer);
        this.clockTimer = null;
      }
      const dateButton = document.getElementById(elementId === 'masterDeckClock' ? 'masterDeckDate' : 'workspaceCyberDate');
      if (dateButton && !dateButton.dataset.gwCalendarBound) {
        dateButton.addEventListener('click', () => this.openProjectCalendar(dateButton));
        dateButton.dataset.gwCalendarBound = '1';
      }
      if (!document.getElementById(elementId)) return;
      const update = () => {
        const el = document.getElementById(elementId);
        if (!el) return;
        const parts = new Intl.DateTimeFormat('en-US', {timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, month: 'short', day: '2-digit'}).formatToParts(new Date());
        const value = Object.fromEntries(parts.map(({type, value}) => [type, value]));
        el.textContent = `${value.hour}:${value.minute}:${value.second}`;
        const monthEl = document.getElementById('masterDeckDateMonth');
        const dayEl = document.getElementById('masterDeckDateDay');
        if (monthEl) monthEl.textContent = String(value.month || '---').toUpperCase();
        if (dayEl) dayEl.textContent = value.day || '--';
      };
      update();
      this.clockTimer = setInterval(update, 1000);
    },

    // 当前页项目排期弹窗：复用真实项目接口，日期按钮不会改变当前 URL。
    openProjectCalendar: async function(returnFocus) {
      const dialog = this.ensureProjectCalendarDialog();
      if (!dialog) return;
      this.projectCalendarReturnFocus = returnFocus || document.activeElement;
      window.FloatingDismissal?.register(dialog, {
        kind: 'native-dialog', content: '.gw-project-calendar-shell',
        trigger: this.projectCalendarReturnFocus, close: () => this.closeProjectCalendar()
      });
      if (!dialog.open) dialog.showModal();
      const body = dialog.querySelector('[data-project-calendar-body]');
      if (body) body.innerHTML = '<div class="gw-calendar-loading">正在读取真实项目排期…</div>';
      try {
        const response = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)('/api/asset-registry/projects?archived=false', {credentials: 'same-origin', cache: 'no-store'});
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const payload = await response.json();
        const projects = Array.isArray(payload) ? payload : (Array.isArray(payload?.projects) ? payload.projects : []);
        this.renderProjectCalendar(projects);
      } catch (error) {
        if (body) body.innerHTML = `<div class="gw-calendar-empty"><strong>暂时无法读取项目排期</strong><span>真实项目接口返回异常，请稍后重试。</span><button type="button" data-project-calendar-retry class="hw-btn">重试</button></div>`;
      }
    },

    ensureProjectCalendarDialog: function() {
      let dialog = document.getElementById('gwProjectCalendarDialog');
      if (dialog) return dialog;
      dialog = document.createElement('dialog');
      dialog.id = 'gwProjectCalendarDialog';
      dialog.className = 'gw-project-calendar-dialog';
      dialog.setAttribute('aria-labelledby', 'gwProjectCalendarTitle');
      dialog.setAttribute('aria-modal', 'true');
      dialog.innerHTML = `
        <div class="gw-project-calendar-shell">
          <header class="gw-project-calendar-head">
            <div>
              <div class="gw-project-calendar-kicker">项目排期 · REAL PROJECT ROUTE</div>
              <h2 id="gwProjectCalendarTitle">工作流计划</h2>
              <p data-project-calendar-summary>正在读取真实项目数据…</p>
            </div>
            <button type="button" class="btn-hw-round gw-project-calendar-close" data-project-calendar-close data-floating-close aria-label="关闭项目排期"><span class="btn-hw-round-inner" aria-hidden="true">×</span></button>
          </header>
          <div class="gw-project-calendar-body" data-project-calendar-body></div>
          <footer class="gw-project-calendar-foot"><span>点击任务条进入对应真实项目</span><span>NOW · Asia/Shanghai</span></footer>
        </div>`;
      document.body.appendChild(dialog);
      dialog.addEventListener('click', event => {
        const close = event.target.closest?.('[data-project-calendar-close]');
        if (close) this.closeProjectCalendar();
        const retry = event.target.closest?.('[data-project-calendar-retry]');
        if (retry) this.openProjectCalendar(this.projectCalendarReturnFocus);
        const project = event.target.closest?.('[data-project-calendar-project]');
        if (project) {
          const id = String(project.dataset.projectCalendarProject || '').trim();
          if (id) {
            localStorage.setItem('workspace_project_id', id);
            window.location.href = `/static/pages/projects.html?project_id=${encodeURIComponent(id)}`;
          }
        }
      });
      // Escape、外部关闭与焦点返还统一由 FloatingDismissal 处理。
      dialog.addEventListener('close', () => { this.projectCalendarReturnFocus = null; });
      return dialog;
    },

    closeProjectCalendar: function() {
      const dialog = document.getElementById('gwProjectCalendarDialog');
      if (dialog?.open) dialog.close();
    },

    renderProjectCalendar: function(projects) {
      const dialog = document.getElementById('gwProjectCalendarDialog');
      const body = dialog?.querySelector('[data-project-calendar-body]');
      const summary = dialog?.querySelector('[data-project-calendar-summary]');
      if (!body) return;
      const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
      const time = value => {
        const parsed = value ? new Date(typeof value === 'number' && value < 1e12 ? value * 1000 : value).getTime() : 0;
        return Number.isFinite(parsed) ? parsed : 0;
      };
      const dayOrdinal = value => {
        const current = new Date(value);
        return Math.floor(Date.UTC(current.getFullYear(), current.getMonth(), current.getDate()) / 86400000);
      };
      // 契约对齐：项目中心 API 的稳定实体 ID 字段为 project_id（见 docs/contracts/PROJECTS-HUB-INTERFACE-CATALOG.yaml），
      // 此处归一化为内部 id，否则排期条 data-project-calendar-project 为空、点击跳转静默失效。
      const normalized = projects.map(project => ({ ...project, id: project.id || project.project_id }));
      const scheduled = normalized.filter(project => time(project.start_at) && time(project.due_at) && time(project.due_at) >= time(project.start_at));
      const unscheduled = normalized.length - scheduled.length;
      if (summary) summary.textContent = `${scheduled.length} 个项目已排期 · ${unscheduled} 个项目未排期`;
      const unscheduledProjects = normalized.filter(project => !scheduled.includes(project));
      const unscheduledMarkup = unscheduledProjects.length
        ? `<section class="gw-calendar-unscheduled"><h3>未排期项目</h3><div>${unscheduledProjects.map(project => `<button type="button" data-project-calendar-project="${esc(project.id)}" class="hw-btn"><span>${esc(project.name || project.title || '未命名项目')}</span><small>${esc(project.id || '')}</small></button>`).join('')}</div></section>`
        : '';
      if (!scheduled.length) {
        body.innerHTML = `<div class="gw-calendar-empty"><strong>暂无已排期项目</strong><span>项目详情仍来自真实项目接口。</span></div>${unscheduledMarkup}`;
        return;
      }
      const min = Math.min(...scheduled.map(project => time(project.start_at)));
      const max = Math.max(Date.now(), ...scheduled.map(project => time(project.due_at)));
      const span = Math.max(86400000, max - min);
      const date = value => new Intl.DateTimeFormat('zh-CN', {timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit'}).format(new Date(value));
      const ticks = Array.from({length: 8}, (_, index) => `<span>${date(min + (span * index / 7))}</span>`).join('');
      const nowLeft = Math.max(0, Math.min(100, (Date.now() - min) / span * 100));
      const colors = ['ivory', 'obsidian', 'emerald', 'gold'];
      const rows = scheduled.sort((a, b) => time(a.start_at) - time(b.start_at)).map((project, index) => {
        const left = (time(project.start_at) - min) / span * 100;
        const width = Math.max(3, (time(project.due_at) - time(project.start_at)) / span * 100);
        const duration = Math.max(1, dayOrdinal(time(project.due_at)) - dayOrdinal(time(project.start_at)) + 1);
        return `<div class="gw-calendar-row"><strong title="${esc(project.name || project.title || '未命名项目')}">${esc(project.name || project.title || '未命名项目')}</strong><div class="gw-calendar-track"><button type="button" class="gw-calendar-bar gw-calendar-bar-${colors[index % colors.length]}" data-project-calendar-project="${esc(project.id)}" style="left:${left.toFixed(2)}%;width:${width.toFixed(2)}%"><span>${esc(project.name || project.title || '未命名项目')}</span><b>${duration} 天</b></button></div></div>`;
      }).join('');
      body.innerHTML = `<div class="gw-calendar-axis"><span>WORKFLOW PLAN</span><div>${ticks}</div></div><div class="gw-calendar-grid"><i class="gw-calendar-now" style="left:${nowLeft.toFixed(2)}%" aria-hidden="true"><b>NOW</b></i>${rows}</div>${unscheduledMarkup}`;
    },

    // 2. Dual Trapezoid VU Meters Engine
    //    Phase 12 A4：后端已真实接入 /api/observability/health（psutil CPU/内存/磁盘读数）。
    //    这里用真实响应驱动表针；请求失败或读数缺失时降级显示显式「未接入」，
    //    绝不用随机数或常量曲线伪造 CPU/RAM 负载。
    vuState: {
      cpu: { current: 0, target: 0, minAngle: -72, maxAngle: 72 },
      ram: { current: 0, target: 0, minAngle: -72, maxAngle: 72 },
      // 仅当成功读到真实遥测读数时才置为 true；否则保持 false 走显式降级。
      integrated: false,
      lastSyncAt: 0,
      refreshTimer: null
    },

    setVUMeter: function(metric, percent) {
      // 只有真实遥测接线（integrated=true）才允许驱动表针；否则一律忽略，
      // 防止调用方在无端点时把界面推成「看起来在测量」。
      if (!this.vuState.integrated || !this.vuState[metric]) return;
      const value = Number(percent);
      if (!Number.isFinite(value)) return;
      this.vuState[metric].target = Math.max(0, Math.min(100, value));
    },

    probeAccessUnavailableKind: function() {
      return !authGate.loaded || this.authState.degradation === 'unavailable'
        ? 'service_unavailable' : 'unauthorized';
    },

    /** 最近一次已验证的遥测内存缓存：仅存页面内存，401/403/登出立即清空，供 SPA 切页首帧回放。 */
    telemetryCache: { online: null, vu: null, gpu: null, pipeline: null },

    clearTelemetryCache: function() {
      this.telemetryCache = { online: null, vu: null, gpu: null, pipeline: null };
    },

    /**
     * 读取真实硬件遥测并驱动 VU 表。
     * 数据来源：GET /api/observability/health 的 hardware_telemetry 检查项；
     * 只在拿到有限数值时接线（integrated=true），失败/缺失一律显式降级。
     */
    syncTelemetry: async function() {
      const markUnavailable = kind => {
        if (typeof this.markTelemetryUnavailable === 'function') this.markTelemetryUnavailable(kind);
      };
      const markGpuUnavailable = kind => {
        if (typeof this.applyGpuTelemetry === 'function') this.applyGpuTelemetry({ status: kind });
      };
      const clearCache = () => {
        if (typeof this.clearTelemetryCache === 'function') this.clearTelemetryCache();
      };
      if (!authGate.canRead('/api/observability/health')) {
        clearCache();
        // 保持被独立调用/轻量测试接收器调用时兼容；真实 HardwareDeck 始终会更新顶栏状态。
        const kind = typeof this.probeAccessUnavailableKind === 'function'
          ? this.probeAccessUnavailableKind() : 'unauthorized';
        markUnavailable(kind);
        markGpuUnavailable(kind);
        return;
      }
      const authRevision = authGate.revision;
      try {
        const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)('/api/observability/health', {
          credentials: 'same-origin',
          cache: 'no-store',
          signal: AbortSignal.timeout(15000)
        });
        if (res.status === 401) {
          clearCache();
          markUnavailable('unauthorized');
          markGpuUnavailable('unauthorized');
          authGate.invalidate(401, authRevision, '/api/observability/health');
          return;
        }
        if (!res.ok) {
          const kind = res.status === 403 ? 'forbidden'
            : (res.status === 503 || res.status >= 500 ? 'service_unavailable' : 'not_integrated');
          if (res.status === 403) clearCache();
          markUnavailable(kind);
          markGpuUnavailable(kind);
          return;
        }
        const data = await res.json();
        const checks = Array.isArray(data && data.checks) ? data.checks : [];
        const hw = checks.filter(function (c) { return c && c.name === 'hardware_telemetry'; })[0];
        const metrics = hw && hw.metrics ? hw.metrics : null;
        const cpu = metrics ? Number(metrics.cpu_percent) : NaN;
        const mem = metrics ? Number(metrics.memory_percent) : NaN;
        if (hw && hw.status === 'ok' && Number.isFinite(cpu) && Number.isFinite(mem)) {
          this.vuState.integrated = true;
          this.vuState.lastSyncAt = Date.now();
          if (this.telemetryCache) {
            this.telemetryCache.vu = { cpu, mem };
            this.telemetryCache.pipeline = hw;
          }
          this.applyVUMeterReading(cpu, mem);
        } else {
          if (this.telemetryCache) this.telemetryCache.vu = null;
          markUnavailable(hw ? hw.status : 'not_integrated');
        }
        // 同一次 health 应答里消费真实 GPU 检查项（无则显式降级）。
        const gpu = checks.filter(function (c) { return c && c.name === 'gpu_telemetry'; })[0] || null;
        if (this.telemetryCache) this.telemetryCache.gpu = gpu && gpu.status === 'ok' ? gpu : null;
        this.applyGpuTelemetry(gpu);
        this.applyPipelineReadouts(hw);
      } catch (e) {
        markUnavailable('service_unavailable');
        markGpuUnavailable('service_unavailable');
      }
    },

    /**
     * 真实 GPU 遥测：消费同一次 GET /api/observability/health 的 gpu_telemetry 检查项。
     * 只在 checks 里 gpu_telemetry.status===ok 且字段有限时接线；缺失一律显式降级。
     * 设备清单/显存/利用率全部来自 nvidia-smi，绝不伪造设备型号或数值。
     */
    /** 最近一次真实 GPU 检查项：供后注入的顶栏推子回放，避免出现「读取中」空窗。 */
    lastGpuCheck: null,

    applyGpuTelemetry: function(check) {
      this.lastGpuCheck = check || null;
      const ok = check && check.status === 'ok' && check.metrics;
      const util = ok ? Number(check.metrics.gpu_utilization_percent) : NaN;
      const vram = ok ? Number(check.metrics.gpu_memory_percent) : NaN;
      const devices = ok && Array.isArray(check.metrics.devices) ? check.metrics.devices : [];
      const kind = (check && check.status) === 'ok' ? 'ok'
        : (check && ['service_unavailable', 'unauthorized', 'forbidden'].includes(check.status) ? check.status : 'not_integrated');

      const utilNode = document.getElementById('gpuUtilReadout');
      const vramNode = document.getElementById('gpuVramReadout');
      const cluster = document.getElementById('gpuClusterStatus');
      const capNode = document.getElementById('gpuVramCapReadout');

      if (Number.isFinite(util) && utilNode) {
        utilNode.textContent = Math.round(util) + '%';
        utilNode.className = 'gw-type-body-sm font-mono text-cyan-300 font-bold';
        utilNode.removeAttribute('data-gw-degradation');
        utilNode.title = '真实 GPU 平均利用率（nvidia-smi，' + devices.length + ' 台设备）';
      }
      if (Number.isFinite(vram) && vramNode) {
        vramNode.textContent = Math.round(vram) + '%';
        vramNode.className = 'gw-type-body-sm font-mono text-cyan-300 font-bold';
        vramNode.removeAttribute('data-gw-degradation');
        vramNode.title = '真实显存占用率（nvidia-smi 平均值）';
      }

      // workbench-shell.js 注入的顶栏 FLUX/VRAM 推子：同一真实读数驱动，缺失即显式降级。
      // 修复背景：该块原先永久写死「本切片无任何真实算力/GPU 遥测数据源」，与已接入的
      // nvidia-smi 遥测自相矛盾（同一条顶栏另一侧正显示真实读数）。
      [['data-gw-gpu-util', util], ['data-gw-gpu-vram', vram]].forEach(function (pair) {
        const key = pair[0];
        const value = pair[1];
        const node = document.querySelector('[' + key + ']');
        const fill = document.querySelector('[' + key + '-fill]');
        const thumb = document.querySelector('[' + key + '-thumb]');
        if (Number.isFinite(value) && ok) {
          const pct = Math.max(0, Math.min(100, Math.round(value)));
          if (node) {
            node.textContent = pct + '%';
            node.className = 'text-cyan-300';
            node.removeAttribute('data-gw-degradation');
            node.title = '真实读数（nvidia-smi via /api/observability/health，' + devices.length + ' 台设备）';
          }
          if (fill) fill.style.width = pct + '%';
          if (thumb) thumb.style.left = pct + '%';
        } else {
          if (node) {
            node.textContent = kind === 'service_unavailable' ? '暂不可用'
              : (kind === 'unauthorized' ? '未认证' : (kind === 'forbidden' ? '权限不足' : '未接入'));
            node.className = 'text-amber-300';
            node.setAttribute('data-gw-degradation', kind);
            node.title = '无真实 GPU 遥测读数（nvidia-smi 不可用或未检出设备）';
          }
          if (fill) fill.style.width = '0%';
          if (thumb) thumb.style.left = '0%';
        }
      });

      const badge = document.getElementById('gpuClusterCountBadge');
      if (badge) {
        if (ok && devices.length) {
          badge.textContent = devices.length + ' 台真实 GPU';
          badge.className = 'gw-type-body-sm font-mono px-1 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 shrink-0';
          badge.removeAttribute('data-gw-degradation');
          badge.title = '真实 GPU 设备数（nvidia-smi）';
        } else {
          badge.textContent = '未接入';
          badge.className = 'gw-type-body-sm font-mono px-1 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 shrink-0';
          badge.setAttribute('data-gw-degradation', kind);
        }
      }

      // 项目卡的「算力集群」格：同一真实 GPU 读数（全部匹配元素一起改写）。
      document.querySelectorAll('[data-gw-gpu-cluster]').forEach(function (el) {
        if (ok && devices.length) {
          el.textContent = devices.length + ' 台 GPU';
          el.className = 'gw-type-body-sm font-mono font-bold text-cyan-300 leading-tight';
          el.removeAttribute('data-gw-degradation');
          el.title = '真实 GPU 设备数（nvidia-smi，' + devices.length + ' 台）';
        } else {
          el.textContent = '未接入';
          el.className = 'gw-type-body-sm font-mono font-bold text-slate-500 leading-tight';
          el.setAttribute('data-gw-degradation', kind);
          el.title = '无真实 GPU 遥测（nvidia-smi 不可用或未检出设备）';
        }
      });

      const grid = document.getElementById('gpuDeviceGrid');
      if (grid) {
        if (ok && devices.length) {
          grid.innerHTML = devices.map(function (d) {
            const memPct = Number.isFinite(Number(d.memory_utilization_percent))
              ? Math.round(Number(d.memory_utilization_percent)) + '%' : '—';
            return '<div class="bay-inset py-0.5 px-1.5 rounded-md flex items-center justify-between gw-type-body-sm font-mono">'
              + '<span class="text-slate-300 truncate" title="' + String(d.name || '') + '">'
              + String(d.name || ('GPU #' + d.index)) + '</span>'
              + '<span class="text-cyan-300 font-bold">' + Math.round(Number(d.utilization_percent) || 0) + '%</span>'
              + '<span class="text-slate-400">' + memPct + '</span></div>';
          }).join('');
        } else {
          grid.innerHTML = '<div class="col-span-2 bay-inset py-0.5 px-1.5 rounded-md gw-type-body-sm font-mono text-amber-300" '
            + 'data-gw-degradation="' + kind + '">无真实 GPU 遥测（nvidia-smi 不可用或未检出设备）</div>';
        }
      }
      if (capNode) {
        if (ok && devices.length) {
          const totalMib = devices.reduce(function (a, d) { return a + (Number(d.memory_total_mib) || 0); }, 0);
          capNode.textContent = 'VRAM 合计上限 ' + (totalMib / 1024).toFixed(1) + ' GiB';
          capNode.className = 'gw-type-body-sm font-mono text-slate-300 font-semibold';
          capNode.removeAttribute('data-gw-degradation');
          capNode.title = '真实显存上限合计（nvidia-smi，' + devices.length + ' 台设备）';
        } else {
          capNode.textContent = 'VRAM 上限未接入';
          capNode.setAttribute('data-gw-degradation', kind);
          capNode.title = '无真实 GPU 遥测，未读取显存上限';
        }
      }
      if (cluster) {
        if (ok) {
          cluster.className = 'gw-type-body-sm font-mono text-emerald-400 flex items-center';
          cluster.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-emerald-400 mr-1"></span>GPU 遥测已接入（' + devices.length + ' 台）';
          cluster.removeAttribute('data-gw-degradation');
          cluster.title = '真实数据源：nvidia-smi via GET /api/observability/health';
        } else {
          cluster.className = 'gw-type-body-sm font-mono text-amber-300 flex items-center';
          cluster.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-amber-400 mr-1 animate-pulse"></span>'
            + (kind === 'service_unavailable' ? 'GPU 遥测暂不可用' : 'GPU 遥测未接入');
          cluster.setAttribute('data-gw-degradation', kind);
        }
      }
    },

    /**
     * 「流程管线 / 缓冲」类状态位：统一由同一次 health 的 hardware_telemetry 真实读数驱动。
     * 无真实读数时如实降级，绝不显示伪造百分比。
     */
    applyPipelineReadouts: function(hw) {
      const ok = hw && hw.status === 'ok' && hw.metrics;
      const m = ok ? hw.metrics : null;
      const kind = (hw && hw.status === 'ok') ? 'ok'
        : (hw && hw.status === 'service_unavailable' ? 'service_unavailable' : 'not_integrated');
      const sets = [
        ['flowPipelineReadout', m ? Number(m.disk_percent) : NaN, '磁盘占用'],
        ['bufferReadout', m ? Number(m.memory_percent) : NaN, '内存占用']
      ];
      sets.forEach(function (entry) {
        const node = document.getElementById(entry[0]);
        if (!node) return;
        const value = entry[1];
        if (Number.isFinite(value)) {
          node.textContent = Math.round(value) + '%';
          node.className = node.className.replace(/text-amber-300/g, 'text-cyan-300');
          node.removeAttribute('data-gw-degradation');
          node.title = '真实宿主机读数（' + entry[2] + '，来自 /api/observability/health）';
        } else {
          node.textContent = '未接入';
          node.setAttribute('data-gw-degradation', kind);
          node.title = '无真实宿主机遥测读数，未读取任何指标';
        }
      });
    },

    /** 真实读数写入表针与读数位（不再标记降级）。 */
    applyVUMeterReading: function(cpuPercent, memoryPercent) {
      this.setVUMeter('cpu', cpuPercent);
      this.setVUMeter('ram', memoryPercent);
      [['cpu', 'cpuValText'], ['ram', 'ramValText']].forEach(function (entry) {
        const textEl = document.getElementById(entry[1]);
        if (!textEl) return;
        textEl.removeAttribute('data-gw-degradation');
        textEl.removeAttribute('title');
      });
    },

    /** 遥测不可用：表针归零并显式标注原因，绝不显示假数值。 */
    markTelemetryUnavailable: function (kind) {
      this.vuState.integrated = false;
      const label = kind === 'service_unavailable' ? '暂不可用'
        : (kind === 'unauthorized' ? '未认证'
        : (kind === 'forbidden' ? '权限不足' : '未接入'));
      const degradation = ['service_unavailable', 'unauthorized', 'forbidden'].includes(kind) ? kind : 'not_integrated';
      const reason = kind === 'service_unavailable'
        ? '硬件遥测暂不可用，未读取到真实 CPU/RAM 负载数据'
        : (kind === 'unauthorized'
          ? '当前未认证，未请求受保护的 CPU/RAM 遥测数据'
          : (kind === 'forbidden'
            ? '当前无权读取 CPU/RAM 遥测数据'
            : '未读取到真实硬件遥测读数，无真实 CPU/RAM 负载数据'));
      [['cpu', 'svgNeedleCPU', 'cpuValText'], ['ram', 'svgNeedleRAM', 'ramValText']].forEach(function (entry) {
        const needle = document.getElementById(entry[1]);
        const textEl = document.getElementById(entry[2]);
        if (needle) needle.setAttribute('transform', 'rotate(0 74 48)');
        if (textEl) {
          textEl.textContent = label;
          textEl.setAttribute('data-gw-degradation', degradation);
          textEl.setAttribute('title', reason);
        }
      });
    },

    initVUMeters: function() {
      // 先显式降级占位，随后立即用真实 /health 读数覆盖；不启动任何随机抖动。
      this.markTelemetryUnavailable('not_integrated');

      const animate = () => {
        const cpuNeedle = document.getElementById('svgNeedleCPU');
        const cpuText = document.getElementById('cpuValText');
        const ramNeedle = document.getElementById('svgNeedleRAM');
        const ramText = document.getElementById('ramValText');
        ['cpu', 'ram'].forEach(key => {
          const st = this.vuState[key];
          const val = Math.max(0, Math.min(100, st.target));
          st.current += (val - st.current) * 0.12;
          const angle = st.minAngle + (st.current / 100) * (st.maxAngle - st.minAngle);
          if (key === 'cpu' && cpuNeedle) {
            cpuNeedle.setAttribute('transform', 'rotate(' + angle.toFixed(1) + ' 74 48)');
            if (cpuText && this.vuState.integrated) cpuText.textContent = Math.round(st.current) + '%';
          } else if (key === 'ram' && ramNeedle) {
            ramNeedle.setAttribute('transform', 'rotate(' + angle.toFixed(1) + ' 74 48)');
            if (ramText && this.vuState.integrated) ramText.textContent = Math.round(st.current) + '%';
          }
        });
        requestAnimationFrame(animate);
      };
      requestAnimationFrame(animate);

      // 真实接线：首帧读取 + 周期刷新（15s），只消费后端真实读数。
      this.syncTelemetry();
      if (this.vuState.refreshTimer) clearInterval(this.vuState.refreshTimer);
      this.vuState.refreshTimer = setInterval(() => { this.syncTelemetry(); }, 15000);
    },

    // 硬件浮窗沿用唯一FloatingDismissal栈；程序保存成功关闭不重复询问草稿。
    modalDrafts: new WeakMap(),
    snapshotDraft: function(content) {
      if (!content || !content.querySelectorAll) return '[]';
      const inputs = Array.from(content.querySelectorAll('input:not([type="hidden"]),textarea,select,[contenteditable="true"]'))
        .filter(el => {
          if (!el) return false;
          if (el.id === 'localRecoverySaved') return false;
          if (typeof el.hasAttribute === 'function') {
            if (el.hasAttribute('data-floating-ignore-draft') || el.hasAttribute('data-no-draft') || el.hasAttribute('data-gw-no-draft')) return false;
          }
          if (typeof el.matches === 'function') {
            if (el.matches('[data-floating-ignore-draft], [data-no-draft], [data-gw-no-draft], #localRecoverySaved')) return false;
          }
          return true;
        });
      return JSON.stringify(inputs.map(el => [el.id || el.name, el.type === 'checkbox' || el.type === 'radio' ? el.checked : el.isContentEditable ? el.textContent : el.value]));
    },
    finishTrustedLocalRecovery: function() {
      const modal = document.getElementById('accountModal');
      if (modal) {
        const dialog = modal.querySelector('.hw-modal-dialog');
        if (dialog) {
          this.modalDrafts.set(modal, this.snapshotDraft(dialog));
        }
        if (window.FloatingDismissal?.closeSurface) {
          const closed = window.FloatingDismissal.closeSurface(modal);
          if (closed) return;
        }
      }
      this.closeModal('accountModal');
    },
    registerHardwareSurface: function(surface, content, close) {
      if (!surface || !content) return;
      const heading = content.querySelector('h1,h2,h3');
      content.setAttribute('role', 'dialog');
      content.setAttribute('aria-modal', 'true');
      if (heading) {
        if (!heading.id) heading.id = surface.id + '-title';
        content.setAttribute('aria-labelledby', heading.id);
      } else content.setAttribute('aria-label', '工作台面板');
      content.querySelectorAll('button[onclick*="closeModal"],button[onclick*="closeDrawer"]').forEach(button => {
        button.setAttribute('data-floating-close', '');
        if (!button.textContent.trim() && !button.hasAttribute('aria-label')) button.setAttribute('aria-label', '关闭');
      });
      this.modalDrafts.set(surface, this.snapshotDraft(content));
      window.FloatingDismissal?.register(surface, {
        kind: 'modal', content,
        close,
        beforeClose: () => this.modalDrafts.get(surface) === this.snapshotDraft(content) || window.confirm('有未保存的修改，确认放弃并关闭？'),
      });
    },

    // 3. Modal Controls
    openModal: function(modalId) {
      const el = document.getElementById(modalId);
      if (!el) return;
      this.registerHardwareSurface(el, el.querySelector('.hw-modal-dialog'), () => this.closeModal(modalId));
      el.setAttribute('aria-hidden', 'false');
      el.classList.add('open');
      document.body.style.overflow = 'hidden';
      window.FloatingDismissal?.scan();
    },

    closeModal: function(modalId) {
      const el = document.getElementById(modalId);
      if (!el) return;
      el.classList.remove('open');
      el.setAttribute('aria-hidden', 'true');
      if (!document.querySelector('.hw-modal-backdrop.open')) document.body.style.overflow = '';
      window.FloatingDismissal?.scan();
    },

    // 4. Drawer Controls
    openDrawer: function(drawerId) {
      const el = document.getElementById(drawerId);
      if (!el) return;
      const backdrop = document.getElementById(drawerId + '-backdrop');
      if (backdrop) this.registerHardwareSurface(backdrop, el, () => this.closeDrawer(drawerId));
      el.setAttribute('aria-hidden', 'false');
      el.classList.add('open');
      if (backdrop) { backdrop.setAttribute('aria-hidden', 'false'); backdrop.classList.add('open'); }
      window.FloatingDismissal?.scan();
    },

    closeDrawer: function(drawerId) {
      const el = document.getElementById(drawerId);
      if (!el) return;
      el.classList.remove('open');
      el.setAttribute('aria-hidden', 'true');
      const backdrop = document.getElementById(drawerId + '-backdrop');
      if (backdrop) { backdrop.classList.remove('open'); backdrop.setAttribute('aria-hidden', 'true'); }
      window.FloatingDismissal?.scan();
    },

    // 4.5 真实在线状态探针：GET /api/observability/health（Phase 12 已接入）
    // 只依据后端返回的 status/data_status/checks 判定；未接入或异常时如实降级，
    // 绝不无条件渲染绿色「在线」。
    onlineState: { kind: 'unknown', detail: '' },

    syncOnlineStatus: async function(options = {}) {
      const silent = Boolean(options && options.silent);
      if (!authGate.canRead('/api/observability/health')) {
        this.clearTelemetryCache();
        const kind = this.probeAccessUnavailableKind();
        const detail = kind === 'service_unavailable'
          ? '认证状态暂不可用，未请求健康探针'
          : '当前未认证，未请求健康探针';
        this.applyOnlineStatus(kind, detail);
        return;
      }
      const authRevision = authGate.revision;
      const node = document.getElementById('gwOnlineStatus');
      if (!node) return;
      if (!silent) node.textContent = '探测中…';
      try {
        const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)('/api/observability/health', {
          credentials: 'same-origin',
          cache: 'no-store',
          signal: AbortSignal.timeout(15000)
        });
        if (res.status === 401) {
          this.clearTelemetryCache();
          this.applyOnlineStatus('unauthorized', 'health HTTP 401');
          authGate.invalidate(401, authRevision, '/api/observability/health');
          return;
        }
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          const kind = res.status === 403 ? 'forbidden'
            : (res.status === 503 || res.status >= 500 ? 'service_unavailable' : 'not_integrated');
          if (res.status === 403) this.clearTelemetryCache();
          this.applyOnlineStatus(kind, 'health HTTP ' + res.status);
          return;
        }
        const checks = Array.isArray(body.checks) ? body.checks : [];
        const okCount = checks.filter(c => c && c.status === 'ok').length;
        const status = String(body.status || '');
        const dataStatus = String(body.data_status || '');
        const allOk = checks.length > 0 && okCount === checks.length && status === 'ok' && dataStatus === 'ok';
        const resolvedKind = allOk ? 'ok' : 'degraded';
        const resolvedDetail = 'health status=' + status + ' data_status=' + dataStatus + ' ok=' + okCount + '/' + checks.length;
        this.telemetryCache.online = { kind: resolvedKind, detail: resolvedDetail };
        this.applyOnlineStatus(resolvedKind, resolvedDetail);
      } catch (_) {
        this.applyOnlineStatus('service_unavailable', 'health 请求异常');
      }
    },

    applyOnlineStatus: function(kind, detail) {
      const node = document.getElementById('gwOnlineStatus');
      if (!node) return;
      this.onlineState = { kind: kind, detail: detail || '' };
      const leds = [];
      const container = node.parentElement;
      if (container) container.querySelectorAll('span').forEach(s => { if (s !== node) leds.push(s); });
      if (kind === 'ok') {
        node.textContent = '已接入';
        node.className = 'gw-type-body-sm font-mono text-emerald-400 font-semibold';
        node.removeAttribute('data-gw-degradation');
        node.title = '真实探针全部通过（' + detail + '）';
        leds.forEach(s => {
          if (s.className.includes('rounded-full')) {
            s.className = 'relative inline-flex rounded-full h-2 w-2 bg-emerald-400 shadow-[0_0_6px_#34d399]';
          }
        });
      } else if (kind === 'degraded') {
        node.textContent = '部分降级';
        node.className = 'gw-type-body-sm font-mono text-amber-300 font-semibold';
        node.setAttribute('data-gw-degradation', 'degraded');
        node.title = '真实探针存在降级项（' + detail + '）';
      } else if (kind === 'service_unavailable') {
        node.textContent = '暂不可用';
        node.className = 'gw-type-body-sm font-mono text-amber-300 font-semibold';
        node.setAttribute('data-gw-degradation', 'service_unavailable');
        node.title = '健康探测端点暂时不可用（' + detail + '）';
      } else if (kind === 'unauthorized') {
        node.textContent = '未认证';
        node.className = 'gw-type-body-sm font-mono text-amber-300 font-semibold';
        node.setAttribute('data-gw-degradation', 'unauthorized');
        node.title = '当前未认证，未请求受保护的健康探针（' + detail + '）';
      } else if (kind === 'forbidden') {
        node.textContent = '权限不足';
        node.className = 'gw-type-body-sm font-mono text-amber-300 font-semibold';
        node.setAttribute('data-gw-degradation', 'forbidden');
        node.title = '当前无权读取健康探针（' + detail + '）';
      } else {
        node.textContent = '未接入';
        node.className = 'gw-type-body-sm font-mono text-amber-300 font-semibold';
        node.setAttribute('data-gw-degradation', 'not_integrated');
        node.title = '健康探测端点未接入（' + detail + '）';
      }
      // QIN-820 AC1：健康探针状态由 #gwOnlineStatus 唯一承载，不再覆写顶栏中心标题文本与颜色。
    },

    // 4.6 真实阶段进度探针：GET /api/episode-pipelines
    // 侧栏阶段标签只写后端返回的 stage.status；无流水线时如实「无流水线」，
    // 端点/网络异常时如实降级，绝不显示伪造百分比。
    stageState: { kind: 'unknown', detail: '' },

    stageStatusLabel: function(status) {
      return {
        pending: '待开始', running: '进行中', completed: '已完成',
        cancelled: '已取消', failed: '失败'
      }[status] || '状态未知';
    },

    syncStageProgress: async function() {
      if (!authGate.canRead('/api/episode-pipelines')) return;
      const authRevision = authGate.revision;
      const targets = [
        ['busStageScript', 'script'],
        ['busStageVideo', 'video'],
        ['projStageAssets', 'assets'],
        ['projStageVideo', 'video'],
        // '*' 为真实阶段汇总位（已完成/总数）；生产页 STAGE 读数使用。
        ['prodStageReadout', '*']
      ].filter(entry => document.getElementById(entry[0]));
      if (!targets.length) return;
      targets.forEach(entry => {
        const node = document.getElementById(entry[0]);
        node.textContent = '读取中…';
        node.setAttribute('data-gw-degradation', 'not_integrated');
      });
      try {
                // 真实项目 ID 优先：URL ?project_id -> localStorage -> proj-01 回退。
        let stageProjectId = 'proj-01';
        try {
          const fromUrl = new URLSearchParams(window.location.search).get('project_id');
          stageProjectId = fromUrl || localStorage.getItem('workspace_project_id') || 'proj-01';
        } catch (_) { stageProjectId = 'proj-01'; }
        const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)('/api/episode-pipelines?project_id=' + encodeURIComponent(stageProjectId), {
          credentials: 'same-origin',
          cache: 'no-store'
        });
        if (res.status === 401) { authGate.invalidate(401, authRevision, '/api/episode-pipelines'); return; }
        const body = await res.json().catch(() => null);
        if (!res.ok) {
          const kind = res.status === 503 ? 'service_unavailable' : 'not_integrated';
          this.applyStageProgress(targets, null, kind, 'HTTP ' + res.status);
          return;
        }
        const list = Array.isArray(body && body.pipelines) ? body.pipelines : [];
        const pipeline = list[0] || null;
        if (!pipeline) {
          this.applyStageProgress(targets, null, 'empty', '后端返回 pipelines=[]');
          return;
        }
        const stages = Array.isArray(pipeline.stages) ? pipeline.stages : [];
        const byKey = {};
        stages.forEach(stage => { if (stage && stage.stage) byKey[stage.stage] = stage; });
        byKey.__summary = {
          total: stages.length,
          done: stages.filter(s => s && (s.status === 'completed' || s.status === 'cancelled')).length
        };
        this.applyStageProgress(targets, byKey, 'ok', 'pipeline=' + (pipeline.pipeline_id || ''));
      } catch (_) {
        this.applyStageProgress(targets, null, 'service_unavailable', '请求异常');
      }
    },

    applyStageProgress: function(targets, byKey, kind, detail) {
      targets.forEach(entry => {
        const node = document.getElementById(entry[0]);
        if (!node) return;
        // '*' 汇总位：只写真实施工阶段计数，不伪造进度百分比。
        if (entry[1] === '*') {
          if (kind === 'ok' && byKey && byKey.__summary) {
            node.textContent = byKey.__summary.done + '/' + byKey.__summary.total + ' 阶段';
            const allDone = byKey.__summary.done === byKey.__summary.total && byKey.__summary.total > 0;
            node.className = 'gw-type-body-sm font-mono font-bold ' + (allDone ? 'text-emerald-400' : 'text-cyan-300');
            node.removeAttribute('data-gw-degradation');
            node.title = '真实阶段状态：' + byKey.__summary.done + '/' + byKey.__summary.total + ' 已完成（' + detail + '）';
          } else if (kind === 'empty') {
            node.textContent = '无流水线';
            node.className = 'gw-type-body-sm font-mono font-bold text-slate-400';
            node.removeAttribute('data-gw-degradation');
            node.title = '真实应答确为空流水线（' + detail + '）';
          } else {
            node.textContent = kind === 'service_unavailable' ? '暂不可用' : '未接入';
            node.className = 'gw-type-body-sm font-mono font-bold text-amber-300';
            node.setAttribute('data-gw-degradation', kind);
            node.title = '阶段进度读取失败（' + detail + '）';
          }
          return;
        }
        if (kind === 'ok') {
          const stage = byKey ? byKey[entry[1]] : null;
          if (stage) {
            const status = String(stage.status || '');
            node.textContent = this.stageStatusLabel(status);
            if (status === 'completed') node.className = 'gw-type-body-sm font-mono text-emerald-400 shrink-0';
            else if (status === 'running') node.className = 'gw-type-body-sm font-mono text-cyan-300 shrink-0';
            else if (status === 'failed' || status === 'cancelled') node.className = 'gw-type-body-sm font-mono text-rose-400 shrink-0';
            else node.className = 'gw-type-body-sm font-mono text-slate-400 shrink-0';
            node.removeAttribute('data-gw-degradation');
            node.title = '真实阶段状态：' + status + '（' + detail + '）';
          } else {
            node.textContent = '无该阶段';
            node.className = 'gw-type-body-sm font-mono text-slate-400 shrink-0';
            node.setAttribute('data-gw-degradation', 'not_integrated');
            node.title = '流水线中不含该阶段（' + detail + '）';
          }
        } else if (kind === 'empty') {
          node.textContent = '无流水线';
          node.className = 'gw-type-body-sm font-mono text-slate-400 shrink-0';
          node.removeAttribute('data-gw-degradation');
          node.title = '真实应答确为空流水线（' + detail + '）';
        } else {
          node.textContent = kind === 'service_unavailable' ? '暂不可用' : '未接入';
          node.className = 'gw-type-body-sm font-mono text-amber-300 shrink-0';
          node.setAttribute('data-gw-degradation', kind);
          node.title = '阶段进度读取失败（' + detail + '）';
        }
      });
    },

    // 5. Real Account & Auth Router Integration (/api/asset-auth)
    setupPromptShown: false,
    recoveryCodesShown: false,

    authState: {
      // 字段与后端 GET /api/asset-auth/status 的真实契约逐字对应（见 api/routes_auth.py）。
      auth_mode: 'local_account',
      oidc_ready: false,
      authenticated: false,
      principal: null,
      login_available: false,
      setup_required: false,
      setup_bootstrap_available: false,
      logout_available: false,
      reason: '',
      loaded: false,
      // 显式降级标记：'ok' | 'not_integrated' | 'unavailable'（禁止用假身份兜底）
      degradation: 'ok',
      degradationStatus: 0,
      // 受信本机状态（QIN-630）：只含布尔与模式，绝不含票据 / 密钥 / 路径 / 主体名。
      // bootstrap_state 是前端兑换状态机，与服务端 mode 互不覆盖。
      trusted_local: {
        enabled: false,
        established: false,
        needs_manual_claim: false,
        mode: 'disabled',
        bootstrap_state: 'idle',
        message: '',
        recovery_codes: []
      }
    },

    syncAuth: async function({quiet = false} = {}) {
      // 并发认证查询共享同一请求；失败仍保留可重试的未知态，不永久锁死工作台。
      if (authGate.inFlight) return authGate.inFlight;
      authGate.revision += 1;
      if (!quiet) authGate.paused.clear();
      const authStartedAt = (window.performance && performance.now) ? performance.now() : Date.now();
      authGate.inFlight = (async () => {
      try {
        const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)('/api/asset-auth/status', {
          credentials: 'same-origin',
          cache: 'no-store',
          signal: AbortSignal.timeout(15000)
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
          // 严格按后端契约读取；authenticated=false 时 principal 必须为 null，绝不臆造身份。
          const authenticated = data.authenticated === true && Boolean(data.principal);
          this.authState.auth_mode = String(data.auth_mode || 'local_account');
          this.authState.oidc_ready = Boolean(data.oidc_ready);
          this.authState.authenticated = authenticated;
          this.authState.principal = authenticated ? (data.principal || null) : null;
          this.authState.login_available = Boolean(data.login_available);
          this.authState.setup_required = Boolean(data.setup_required);
          this.authState.setup_bootstrap_available = Boolean(data.setup_bootstrap_available);
          this.authState.logout_available = Boolean(data.logout_available);
          this.authState.reason = String(data.reason || '');
          this.authState.degradation = 'ok';
          this.authState.degradationStatus = res.status;
          this.authState.loaded = true;
          // 受信本机块是纯增量字段：旧后端缺失时保持默认「未启用」，前端回落密码登录。
          if (data.trusted_local && typeof data.trusted_local === 'object') {
            const trusted = data.trusted_local;
            this.authState.trusted_local.enabled = Boolean(trusted.enabled);
            this.authState.trusted_local.established = Boolean(trusted.established);
            this.authState.trusted_local.needs_manual_claim = Boolean(trusted.needs_manual_claim);
            this.authState.trusted_local.mode = String(trusted.mode || 'disabled');
          }
          authGate.loaded = true;
          authGate.authenticated = authenticated;
          authGate.status = res.status;
          const nowMs = (window.performance && performance.now) ? performance.now() : Date.now();
          this.authState.latencyMs = Math.max(0, Math.round(nowMs - authStartedAt));
        } else {
          this.markAuthUnavailable(res.status, data && data.detail);
        }
      } catch (e) {
        this.markAuthUnavailable(0, undefined);
      }
      this.updateAuthDOM();
      if (!quiet || !authGate.isAuthenticated()) window.dispatchEvent(new CustomEvent('gw-auth-state', { detail: { ...this.authState } }));
      if (!quiet && authGate.isAuthenticated()) { this.syncTelemetry(); this.syncOnlineStatus(); this.syncStageProgress(); }

      // QIN-633 / QIN-634 个人本机可信直入守卫：
      // 正在兑换或已认证时，绝不误弹「首次设置 · 创建管理员」；
      // 个人本机模式下已认证且已建立本机身份时，静默直入工作台（不弹恢复码或登录窗，
      // 恢复找回能力保留在底层待团队协作接入）；若 accountModal 处于打开状态则安全关闭。
      const isBootstrapping = Boolean(window.GWTrustedLocal && (window.GWTrustedLocal.state === 'bootstrapping'));
      if (this.authState.auth_mode === 'local_account' && this.authState.setup_required && !this.authState.authenticated && !isBootstrapping && !this.setupPromptShown) {
        this.setupPromptShown = true;
        this.openAccountModal();
      } else if (this.authState.authenticated && this.authState.trusted_local?.established) {
        if (document.getElementById('accountModal')?.classList.contains('open')) {
          this.closeModal('accountModal');
        }
      } else if (document.getElementById('accountModal')?.classList.contains('open')) {
        this.renderAccountModalContent();
      }
      return this.authState;
      })();
      try { return await authGate.inFlight; } finally { authGate.inFlight = null; }
    },

    /**
     * 受信本机首启：等待一次性启动票据的兑换结果（QIN-630）。
     *
     * 兑换未决前**不**发起状态同步，避免 `setup_required` 在本机所有者建立前
     * 误弹「创建管理员」弹窗。超时或失败一律回落既有密码登录路径，绝不伪造身份。
     */
    awaitTrustedLocal: async function() {
      const trusted = window.GWTrustedLocal;
      if (!trusted || typeof trusted.ready?.then !== 'function') return null;
      // 上限略高于引导侧的超时阈值：引导已自行兜底，这里只防引导脚本异常不落地。
      const guard = new Promise(resolve => {
        window.setTimeout(() => resolve(null), 8000);
      });
      const detail = await Promise.race([trusted.ready, guard]);
      const state = String(detail?.state || trusted.state || 'idle');
      this.authState.trusted_local.bootstrap_state = state;
      this.authState.trusted_local.message = String(detail?.message || '');
      const codes = Array.isArray(detail?.recovery_codes)
        ? detail.recovery_codes
        : (Array.isArray(trusted.recovery_codes) ? trusted.recovery_codes : []);
      this.authState.trusted_local.recovery_codes = codes;
      return detail;
    },

    /**
     * 认证服务不可用 / 未接入：显式降级。
     * 绝不臆造 principal（历史缺陷：404 时伪造 admin / 本地管理员 / 系统管理员）。
     */
    markAuthUnavailable: function(status, detailValue) {
      const degradation = window.GWDegradation;
      const kind = degradation ? degradation.statusKind(status, detailValue) : 'not_integrated';
      this.authState.principal = null;
      this.authState.authenticated = false;
      this.authState.login_available = false;
      this.authState.setup_required = false;
      this.authState.setup_bootstrap_available = false;
      this.authState.logout_available = false;
      this.authState.oidc_ready = false;
      this.authState.degradation = kind === 'service_unavailable' ? 'unavailable' : 'not_integrated';
      this.authState.degradationStatus = status;
      this.authState.loaded = true;
      authGate.loaded = true;
      authGate.authenticated = false;
      authGate.status = Number(status) || 0;
    },

    updateAuthDOM: function() {
      const user = this.authState.authenticated ? this.authState.principal : null;
      const degraded = Boolean(this.authState.degradation) && this.authState.degradation !== 'ok';
      const roleMap = { admin: '管理员', editor: '编辑者', reviewer: '审阅者' };
      const roleLabel = user ? (roleMap[user.role] || user.role) : '访客';
      // 显式降级：认证服务未接入/不可用时明说原因，绝不显示「本地模式 / 已登录」。
      const stateLabel = degraded
        ? (this.authState.degradation === 'unavailable' ? '认证服务暂不可用' : '认证服务未接入')
        : (user ? `${roleLabel} · 已登录`
          : (this.authState.login_available ? '未登录 · 点击登录' : '未登录'));

      const nameText = degraded ? '未登录'
        : (user ? (user.display_name || user.username) : '未登录');
      const initial = degraded ? '?'
        : (user ? (user.display_name || user.username || 'AD').substring(0, 2).toUpperCase() : '?');

      document.querySelectorAll('.hw-user-name, #hwUserDisplayName').forEach(el => el.textContent = nameText);
      document.querySelectorAll('.hw-user-role, #hwUserRoleBadge').forEach(el => el.textContent = stateLabel);
      document.querySelectorAll('.hw-user-avatar, #hwUserAvatarInitial').forEach(el => {
        if (el.tagName === 'DIV' || el.tagName === 'SPAN') el.textContent = initial;
      });
      document.querySelectorAll('.hw-user-led, #hwUserLedStatus').forEach(el => {
        if (user && !degraded) {
          el.className = 'w-1.5 h-1.5 rounded-full bg-emerald-400 ml-1.5 shadow-[0_0_6px_#10b981]';
        } else {
          // 未接入/未登录：琥珀色脉冲，不使用绿色「就绪」灯。
          el.className = 'w-1.5 h-1.5 rounded-full bg-amber-400 ml-1.5 shadow-[0_0_6px_#f59e0b] animate-pulse';
        }
      });

      // 顶部头像键帽的状态灯：只有真实认证成功才标记 authenticated；
      // 未接入 / 不可用一律标记为未验证，绝不让静态绿色灯被读成「已登录」。
      const identityState = degraded ? 'unavailable' : (user ? 'authenticated' : 'unverified');
      document.querySelectorAll('.hw-avatar-keycap, #hwTopbarAvatar').forEach(el => {
        el.setAttribute('role', 'button');
        el.setAttribute('tabindex', '0');
        el.setAttribute('aria-label', '打开认证中心');
        el.setAttribute('data-gw-identity', identityState);
        el.title = degraded
          ? (identityState === 'unavailable' ? '认证服务暂不可用：点击查看详情' : '认证服务未接入：点击查看详情')
          : (user ? `已登录：${user.display_name || user.username}（${user.role || '—'}）`
            : '未登录：点击打开认证中心');
      });

      // 席位凭据块（index/settings 页共用 ID）：只写真实 /api/asset-auth/status 结果。
      this.syncSeatPanel();
    },

    /**
     * 真实填充「当前席位凭据与治理策略」三格 + SESSION 胶囊。
     * 数据仅来自 /api/asset-auth/status；未接入/未认证时如实降级，绝不伪造身份或凭据回退。
     */
    syncSeatPanel: function() {
      const roleLabels = { admin: '管理员', editor: '编辑者', reviewer: '审阅者' };
      const badge = document.getElementById('settingsSessionBadge');
      const roleEl = document.getElementById('settingsSeatRole');
      const chanEl = document.getElementById('settingsAuthChannel');
      const latEl = document.getElementById('settingsAuthLatency');
      if (!badge && !roleEl && !chanEl && !latEl) return;

      const recoveryPanel = document.getElementById('localRecoverySettings');
      if (recoveryPanel) {
        const canManageCodes = this.authState.authenticated
          && this.authState.auth_mode === 'local_account';
        recoveryPanel.classList.toggle('hidden', !canManageCodes);
      }
      this.syncPermissionsAllowedRootsMount();

      const setText = (node, text) => { if (node) node.textContent = text; };
      const mark = (node, kind, title) => {
        if (!node) return;
        node.setAttribute('data-gw-degradation', kind);
        if (title) node.title = title;
      };
      const clear = (node) => { if (node) node.removeAttribute('data-gw-degradation'); };

      const degraded = Boolean(this.authState.degradation) && this.authState.degradation !== 'ok';
      if (degraded) {
        const kind = this.authState.degradation === 'unavailable' ? 'service_unavailable' : 'not_integrated';
        const label = kind === 'service_unavailable' ? '认证服务暂不可用' : '认证端点未接入';
        setText(badge, label);
        setText(roleEl, label);
        setText(chanEl, '无法获取登录方式');
        setText(latEl, '未测量');
        mark(badge, kind, label);
        mark(roleEl, kind, label);
        mark(chanEl, kind, label);
        mark(latEl, kind, label);
        return;
      }

      const user = this.authState.authenticated ? this.authState.principal : null;
      if (user) {
        const who = user.display_name || user.username || '已登录';
        setText(badge, who);
        setText(roleEl, roleLabels[user.role] || user.role || '已登录');
      } else {
        setText(badge, '未登录');
        setText(roleEl, '访客（未登录）');
      }
      clear(badge);
      clear(roleEl);

      const mode = String(this.authState.auth_mode || 'unknown');
      setText(chanEl, mode === 'local_account' ? '本地账户'
        : (mode === 'oidc' ? '单点登录 (OIDC)' : mode));
      clear(chanEl);

      if (Number.isFinite(this.authState.latencyMs)) {
        setText(latEl, this.authState.latencyMs + ' ms');
        clear(latEl);
      } else {
        setText(latEl, '未测量');
        mark(latEl, 'not_integrated', '未取到真实响应耗时');
      }
    },

    syncPermissionsAllowedRootsMount: function() {
      const mount = document.getElementById('permissionsAllowedRootsMount');
      if (!mount) return;
      const isAdmin = Boolean(this.authState?.authenticated)
        && String(this.authState?.principal?.role || '') === 'admin';
      if (!isAdmin) {
        mount.classList.add('hidden');
        mount.setAttribute('hidden', '');
        mount.innerHTML = '';
        return;
      }
      mount.classList.remove('hidden');
      mount.removeAttribute('hidden');
      if (!this.permissionsRootsBridgeBound) {
        this.permissionsRootsBridgeBound = true;
        window.addEventListener('message', event => {
          if (event.origin !== window.location.origin) return;
          if (event.data?.type !== 'gw-permissions-roots-height') return;
          const height = Number(event.data.height || 0);
          const frame = document.getElementById('permissionsAllowedRootsMount')?.querySelector('iframe');
          if (frame && Number.isFinite(height) && height > 0) {
            frame.style.height = `${Math.max(220, Math.ceil(height))}px`;
          }
        });
        document.addEventListener('click', event => {
          const btn = event.target?.closest?.('[data-section]');
          if (!btn || btn.dataset.section === 'permissions') return;
          const frame = document.getElementById('permissionsAllowedRootsMount')?.querySelector('iframe');
          frame?.contentWindow?.postMessage({ type: 'gw-permissions-section-leave' }, window.location.origin);
        });
        window.addEventListener('pagehide', () => {
          const frame = document.getElementById('permissionsAllowedRootsMount')?.querySelector('iframe');
          frame?.contentWindow?.postMessage({ type: 'gw-permissions-section-leave' }, window.location.origin);
        });
      }
      if (!mount.querySelector('iframe[data-permissions-roots-frame]')) {
        mount.innerHTML = '';
        const frame = document.createElement('iframe');
        frame.className = 'permissions-settings-frame';
        frame.src = '/static/asset-manager.html?settings=permissions&embedded=1';
        frame.title = '允许根权限管理';
        frame.loading = 'lazy';
        frame.setAttribute('data-permissions-roots-frame', '');
        mount.appendChild(frame);
      }
    },


    // 事件委托覆盖动态 shell 替换后的头像，避免外观可点但没有响应。
    bindAccountEntry: function() {
      if (this.accountEntryBound) return;
      this.accountEntryBound = true;
      document.addEventListener('click', event => {
        const avatar = event.target.closest('.hw-avatar-keycap, #hwTopbarAvatar');
        // 兼容仍保留内联入口的页面，避免重复打开模态框。
        if (!avatar || avatar.hasAttribute('onclick')) return;
        this.openAccountModal();
      });
      document.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        const avatar = event.target.closest('.hw-avatar-keycap, #hwTopbarAvatar');
        if (!avatar || event.repeat) return;
        event.preventDefault();
        this.openAccountModal();
      });
    },

    ensureAccountModal: function() {
      let modal = document.getElementById('accountModal');
      if (!modal) {
        modal = document.createElement('div');
        modal.id = 'accountModal';
        modal.className = 'hw-modal-backdrop';
        modal.innerHTML = `
          <div class="hw-modal-dialog w-[460px] p-4 text-slate-200" id="accountModalDialog">
            <!-- 动态渲染内容 -->
          </div>
        `;
        if (document.body) {
          document.body.appendChild(modal);
        }
      }
      return document.getElementById('accountModalDialog');
    },

    // 呼出原生拟物账户认证与管理模态框
    openAccountModal: function() {
      this.ensureAccountModal();
      this.renderAccountModalContent();
      this.openModal('accountModal');
    },

    renderAccountModalContent: function() {
      const dialog = document.getElementById('accountModalDialog');
      if (!dialog) return;
      // 若当前正处于可信首启恢复码展示中，保留该弹窗内容，不被常规账户卡片覆盖
      if (document.getElementById('localRecoveryCodes')) return;
      // 本函数内的 HTML 转义（renderProjectCalendar 里的 esc 是局部作用域，不可复用）。
      const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
      const user = this.authState.authenticated ? this.authState.principal : null;

      const degraded = Boolean(this.authState.degradation) && this.authState.degradation !== 'ok';
      const degradedKind = this.authState.degradation;

      if (degraded) {
        // 显式降级视图：认证路由未接入 / 暂不可用。不提供登录表单，避免误导为可登录。
        const degradedStatus = this.authState.degradationStatus;
        const degradedTitle = degradedKind === 'unavailable' ? '认证服务暂不可用' : '认证服务未接入';
        const degradedBody = degradedKind === 'unavailable'
          ? `后端返回可恢复错误（HTTP ${degradedStatus}），请稍后重试。`
          : `本仓当前切片未提供 /api/asset-auth/* 路由（HTTP ${degradedStatus}），无法登录或管理账户。`;
        dialog.innerHTML = `
          <div class="flex items-center justify-between pb-2 mb-3 border-b border-white/10">
            <div class="flex items-center space-x-2">
              <i data-lucide="plug-zap" class="w-4 h-4 text-amber-300"></i>
              <h3 class="gw-type-section font-bold text-slate-100">${degradedTitle}</h3>
            </div>
            <button type="button" class="btn-hw-round text-slate-400 hover:text-white" onclick="HardwareDeck.closeModal('accountModal')" aria-label="关闭"><span class="btn-hw-round-inner"><i data-lucide="x" class="w-4 h-4"></i></span></button>
          </div>
          <div class="bay-inset p-3 rounded-xl border border-amber-500/30 gw-type-body-sm font-mono text-amber-200" role="status" data-hw-auth-degradation="${degradedKind}">
            <span class="block">该功能尚未接入后端（未纳入当前切片）</span>
            <span class="block mt-1 gw-type-body-sm text-slate-500">${degradedBody}</span>
          </div>
          <div class="pt-3 mt-3 border-t border-white/10 text-right">
            <button type="button" class="hw-btn px-3 py-1.5 rounded-lg gw-type-body-md font-mono text-slate-400 hover:text-white" onclick="HardwareDeck.closeModal('accountModal')">关闭</button>
          </div>
        `;
        if (window.lucide) window.lucide.createIcons();
        return;
      }

      if (user) {
        // 已登录视图
        const roleMap = { admin: '系统管理员 (Super Admin)', editor: '主创编辑者 (Editor)', reviewer: '审阅定剪席 (Reviewer)' };
        dialog.innerHTML = `
          <div class="flex items-center justify-between pb-2 mb-3 border-b border-white/10">
            <div class="flex items-center space-x-2">
              <i data-lucide="shield-check" class="w-4 h-4 text-[#dfc384]"></i>
              <h3 class="gw-type-section font-bold text-slate-100">认证中心 · 账户管理</h3>
            </div>
            <button type="button" class="btn-hw-round text-slate-400 hover:text-white" onclick="HardwareDeck.closeModal('accountModal')" aria-label="关闭"><span class="btn-hw-round-inner"><i data-lucide="x" class="w-4 h-4"></i></span></button>
          </div>

          <div class="space-y-3 gw-type-body-sm relative">
            <div class="bay-inset p-3 rounded-xl flex items-center space-x-3 border border-[#dfc384]/20">
              <div class="w-10 h-10 rounded-full bg-gradient-to-tr from-[#dfc384] to-[#947a57] p-0.5 shadow-lg shrink-0">
                <div class="w-full h-full rounded-full bg-[#08090d] flex items-center justify-center text-[#eddab3] font-bold gw-type-body-md">
                  ${(user.display_name || user.username || 'AD').substring(0, 2).toUpperCase()}
                </div>
              </div>
              <div class="flex-1 min-w-0">
                <div class="gw-type-body-md font-bold text-slate-100 truncate">${user.display_name || user.username}</div>
                <div class="gw-type-body-sm font-mono text-[#dfc384]">${roleMap[user.role] || user.role}</div>
                <div class="gw-type-body-sm font-mono text-slate-500 mt-0.5">账户ID: ${user.username || user.id || '—'} · 已连接后端认证服务</div>
              </div>
              <button type="button" class="hw-btn hw-btn-danger shrink-0" onclick="HardwareDeck.handleLogout()">退出登录</button>
            </div>

            <div class="p-2.5 rounded-xl bg-black/40 border border-white/5 space-y-1.5 gw-type-body-sm font-mono text-slate-400">
              <div class="flex justify-between"><span>会话鉴权方式</span><span class="text-emerald-400">服务端会话 Cookie（HttpOnly）</span></div>
              <div class="flex justify-between"><span>角色来源</span><span class="text-slate-200">${this.authState.auth_mode === 'local_account' ? '本地账户数据库' : 'IdP 组声明映射'}</span></div>
              <div class="flex justify-between"><span>认证模式</span><span class="text-cyan-300">${escapeHtml(this.authState.auth_mode)}</span></div>
              <div class="flex justify-between"><span>本机身份</span><span class="${this.authState.trusted_local?.established ? 'text-emerald-400' : 'text-slate-400'}" data-gw-trusted-local="established">${this.authState.trusted_local?.established ? '本机所有者已建立' : '未建立本机所有者'}</span></div>
              <div class="flex justify-between"><span>状态端点</span><span class="text-slate-300">GET /api/asset-auth/status</span></div>
            </div>

            <!-- QIN-483：保留底部占位行；本地账户入口覆盖其左侧预留位置。 -->
            <div class="pt-2 border-t border-white/10 flex items-center justify-between" aria-hidden="true">
              <span class="h-8 w-full"></span>
            </div>
            ${this.authState.auth_mode === 'local_account'
              ? '<button id="accountRecoveryCodesRegenerate" type="button" class="hw-btn hw-btn-gold absolute bottom-0 left-0" onclick="HardwareDeck.confirmAccountRecoveryCodeRegeneration()">重新生成恢复码</button>'
              : ''}
          </div>
        `;
      } else if (this.authState.auth_mode === 'local_account') {
        this.renderLocalAccountForm(dialog);
      } else {
        // 未登录视图：OIDC 授权码 + PKCE 跳转（本仓不接收用户名/密码，凭据只交给 IdP）
        const loginAvailable = Boolean(this.authState.login_available);
        const loginHint = loginAvailable
          ? '点击下方按钮将跳转到配置的外部身份提供商（IdP）完成登录；本页面不收集、不保存您的密码。'
          : (this.authState.reason || '外部 IdP 未配置或不可用，当前无法登录。');
        dialog.innerHTML = `
          <div class="flex items-center justify-between pb-2 mb-3 border-b border-white/10">
            <div class="flex items-center space-x-2">
              <i data-lucide="lock" class="w-4 h-4 text-[#dfc384]"></i>
              <h3 class="gw-type-section font-bold text-slate-100">曜石身份认证 · 系统登录</h3>
            </div>
            <button type="button" class="btn-hw-round text-slate-400 hover:text-white" onclick="HardwareDeck.closeModal('accountModal')" aria-label="关闭"><span class="btn-hw-round-inner"><i data-lucide="x" class="w-4 h-4"></i></span></button>
          </div>

          <div class="space-y-3 gw-type-body-sm">
            <div class="bay-inset p-3 rounded-xl border border-white/10 gw-type-body-sm font-mono text-slate-400" role="status" data-hw-auth-login="${loginAvailable ? 'available' : 'disabled'}">
              <span class="block">${escapeHtml(loginHint)}</span>
              <span class="block mt-1 gw-type-body-sm text-slate-500">认证模式: ${escapeHtml(this.authState.auth_mode)} · 授权方式: Authorization Code + PKCE (S256)</span>
            </div>

            <div id="hwLoginErrorMsg" class="gw-type-body-sm font-mono text-red-400 hidden"></div>

            <div class="pt-2 border-t border-white/10 flex items-center justify-between">
              <span class="gw-type-body-sm font-mono text-slate-500">发起端点: POST /api/asset-auth/login</span>
              <div class="flex items-center space-x-2">
                <button type="button" class="hw-btn" onclick="HardwareDeck.closeModal('accountModal')">取消</button>
                <button type="button" id="hwLoginSubmitBtn" ${loginAvailable ? '' : 'disabled'} onclick="HardwareDeck.handleLoginSubmit(event)" class="hw-btn hw-btn-gold ${loginAvailable ? '' : 'opacity-50 cursor-not-allowed'}">
                  使用外部身份提供商登录
                </button>
              </div>
            </div>
          </div>
        `;
      }

      if (window.lucide) window.lucide.createIcons();
    },

    // 受信本机在认证中心弹窗的四种可见状态（QIN-630）：本机所有者已建立 / 需人工认领 /
    // 兑换失败 / 回落密码登录。只描述状态，不回显票据、密钥、路径或主体名。
    renderTrustedLocalNotice: function() {
      const trusted = this.authState.trusted_local || {};
      const mode = String(trusted.mode || 'disabled');
      const bootstrap = String(trusted.bootstrap_state || 'idle');
      const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
      let tone = 'text-slate-400';
      let border = 'border-white/10';
      let title = '';
      let body = '';
      let marker = bootstrap;
      if (bootstrap === 'bootstrapping') {
        tone = 'text-cyan-200';
        border = 'border-cyan-500/30';
        title = '正在进入本机…';
        body = '本机一次性启动票据正在兑换，尚未进入主界面。';
      } else if (trusted.established) {
        tone = 'text-emerald-200';
        border = 'border-emerald-500/30';
        title = '本机所有者已建立';
        body = '本机身份已绑定当前账户（自动免登账户无手设密码）；权限仍按既有角色判定，未新增任何权限。若在无痕或新浏览器中看到此登录框，可重新运行启动器自动免登进入，或使用 reset-password 设置固定密码。';
        marker = 'established';
      } else if (trusted.needs_manual_claim || mode === 'needs_manual_claim' || bootstrap === 'needs_claim') {
        tone = 'text-amber-200';
        border = 'border-amber-500/30';
        title = '需人工认领';
        body = '本机已存在本地账户，需由管理员认证后显式认领（命令行 trusted-claim）；不会自动接管既有账户。';
        marker = 'needs_manual_claim';
      } else if (mode === 'unavailable') {
        tone = 'text-amber-200';
        border = 'border-amber-500/30';
        title = '本机身份状态暂不可用';
        body = '无法读取本机绑定状态，请稍后重试或用密码登录。';
        marker = 'unavailable';
      } else if (bootstrap === 'failed') {
        tone = 'text-red-300';
        border = 'border-red-500/30';
        title = '本机自动进入失败';
        body = '一次性启动票据兑换失败，请用下方账号密码登录。';
        marker = 'failed';
      } else if (bootstrap === 'fallback_password' || bootstrap === 'remote_rejected') {
        tone = 'text-amber-200';
        border = 'border-amber-500/30';
        title = bootstrap === 'remote_rejected' ? '非本机来源，已忽略启动票据' : '本机自动进入超时';
        body = '请用下方账号密码登录。';
        marker = bootstrap;
      } else {
        return '';
      }
      return `
        <div class="bay-inset p-3 rounded-xl border ${border} gw-type-body-sm font-mono ${tone}" role="status" data-gw-trusted-local="${escapeHtml(marker)}">
          <span class="block">${escapeHtml(title)}</span>
          <span class="block mt-1 gw-type-body-sm text-slate-500">${escapeHtml(body)}</span>
        </div>`;
    },

    loadLocalSetupModal: function() {
      if (window.GWLocalSetupModal) return Promise.resolve(window.GWLocalSetupModal);
      if (this._localSetupModalPromise) return this._localSetupModalPromise;
      if (typeof document === 'undefined' || !document.head || typeof document.createElement !== 'function') return Promise.resolve(null);
      this._localSetupModalPromise = new Promise(resolve => {
        const done = () => resolve(window.GWLocalSetupModal || null);
        const fail = el => { this._localSetupModalPromise = null; el?.remove?.(); resolve(null); };
        const existing = document.querySelector?.('script[data-gw-local-setup-modal]');
        if (existing) { existing.addEventListener('load', done, { once: true }); existing.addEventListener('error', () => fail(existing), { once: true }); return; }
        const script = document.createElement('script');
        script.src = '/static/js/core/local-setup-modal.js'; script.async = true; script.dataset.gwLocalSetupModal = '1';
        script.onload = done; script.onerror = () => fail(script); document.head.appendChild(script);
      });
      return this._localSetupModalPromise;
    },

    // 本地账户弹窗：优先委托按需模块，未就绪时同步最小降级渲染保障首帧与单文件测试零回归。
    renderLocalAccountForm: function(dialog) {
      if (window.GWLocalSetupModal) { window.GWLocalSetupModal.render(this, dialog); return; }
      const setup = Boolean(this.authState.setup_required);
      const host = String(window.location?.hostname || 'localhost').toLowerCase();
      const showCode = setup && (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host) || this.authState.setup_bootstrap_available);
      dialog.innerHTML = `<div class="flex items-center justify-between pb-3 mb-3 border-b border-white/10"><h3 class="gw-type-section font-bold text-slate-100">${setup ? '首次设置 · 创建管理员' : '本地账户登录'}</h3><button type="button" aria-label="关闭登录" class="hw-btn text-slate-400" onclick="HardwareDeck.closeModal('accountModal')">关闭</button></div>${this.renderTrustedLocalNotice()}<form id="localAccountForm" class="space-y-3" onsubmit="HardwareDeck.handleLocalAccountSubmit(event)"><label class="block gw-type-body-md text-slate-300" for="localUsername">账号</label><input id="localUsername" name="username" class="w-full bg-black/40 border border-white/20 rounded-lg p-2 text-slate-100" autocomplete="username" required minlength="3" maxlength="64" placeholder="${setup ? '3–64位字母、数字、点、短横线或下划线' : '请输入账号'}"><label class="block gw-type-body-md text-slate-300" for="localPassword">密码</label><input id="localPassword" name="password" type="password" class="w-full bg-black/40 border border-white/20 rounded-lg p-2 text-slate-100" autocomplete="${setup ? 'new-password' : 'current-password'}" required minlength="8" maxlength="128" placeholder="${setup ? '至少8位，包含字母和数字' : '请输入密码'}">${setup ? '<label class="block gw-type-body-md text-slate-300" for="localPasswordConfirm">确认密码</label><input id="localPasswordConfirm" type="password" class="w-full bg-black/40 border border-white/20 rounded-lg p-2 text-slate-100" autocomplete="new-password" required minlength="8" maxlength="128">' : ''}${showCode ? '<label class="block gw-type-body-md text-slate-300" for="localBootstrapCode">初始化引导码</label><input id="localBootstrapCode" name="bootstrap_code" type="text" class="w-full bg-black/40 border border-white/20 rounded-lg p-2 font-mono text-slate-100" autocomplete="off" spellcheck="false" maxlength="128">' : ''}<p id="localLoginError" role="alert" class="gw-type-body-sm text-red-300 hidden"></p><button id="localLoginSubmit" type="submit" class="hw-btn hw-btn-gold w-full">${setup ? '创建管理员并登录' : '登录'}</button></form>${setup ? '' : '<button id="showLocalRecoveryReset" type="button" class="mt-3 gw-type-body-sm text-[#dfc384] hover:underline" onclick="HardwareDeck.showLocalRecoveryReset()">用恢复码重置密码</button>'}`;
      this.loadLocalSetupModal().then(mod => {
        if (!mod || !document.getElementById('accountModal')?.classList.contains('open')) return;
        const active = document.getElementById('localAccountForm');
        if (active && (active.querySelector('#localUsername')?.value || active.querySelector('#localPassword')?.value || active.querySelector('#localBootstrapCode')?.value)) return;
        if (!this.authState.authenticated && this.authState.auth_mode === 'local_account') mod.render(this, dialog);
      });
    },

    requestLocalAccount: function(method, path, payload) {
      const api = window.GodsWorkbenchAssetAuthApi;
      if (api && typeof api[method] === 'function') return api[method](payload);
      return (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)(path, {
        method: 'POST', credentials: 'same-origin',
        headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload)
      });
    },

    confirmAccountRecoveryCodeRegeneration: function() {
      if (!window.confirm('确认重新生成恢复码？成功后所有旧恢复码将失效。')) return;
      const dialog = document.getElementById('accountModalDialog');
      if (!dialog) return;
      dialog.innerHTML = `
        <div class="space-y-3">
          <div class="flex items-center justify-between pb-2 border-b border-white/10">
            <h3 class="gw-type-section font-bold text-slate-100">重新生成恢复码</h3>
            <button type="button" class="btn-hw-round text-slate-400 hover:text-white" onclick="HardwareDeck.closeModal('accountModal')" aria-label="关闭"><span class="btn-hw-round-inner"><i data-lucide="x" class="w-4 h-4"></i></span></button>
          </div>
          <p class="gw-type-body-sm text-amber-200" role="status">请输入当前账户密码。密码验证成功后，旧恢复码将全部失效，并仅显示一组新码。</p>
          <form id="accountRecoveryCodeRegenerationForm" class="space-y-2" onsubmit="HardwareDeck.handleAccountRecoveryCodeRegeneration(event)">
            <label class="block gw-type-body-sm text-slate-300" for="accountRecoveryCodeCurrentPassword">当前账户密码</label>
            <input id="accountRecoveryCodeCurrentPassword" name="current_password" type="password" autocomplete="current-password" required maxlength="128" class="w-full bg-black/40 border border-white/20 rounded-lg p-2 text-slate-100" placeholder="输入当前账户密码">
            <p id="accountRecoveryCodeRegenerationError" class="gw-type-body-sm text-red-300 hidden" role="alert"></p>
            <div class="flex justify-between pt-2">
              <button type="button" class="hw-btn" onclick="HardwareDeck.renderAccountModalContent()">取消</button>
              <button type="submit" class="hw-btn hw-btn-gold">验证并重新生成</button>
            </div>
          </form>
        </div>`;
      const password = document.getElementById('accountRecoveryCodeCurrentPassword');
      if (password) password.focus();
      if (window.lucide) window.lucide.createIcons();
    },

    handleAccountRecoveryCodeRegeneration: async function(event) {
      event.preventDefault();
      const form = event.target;
      const password = form.querySelector('#accountRecoveryCodeCurrentPassword');
      const error = document.getElementById('accountRecoveryCodeRegenerationError');
      const button = form.querySelector('button[type="submit"]');
      if (!password || !error || !button) return;
      error.classList.add('hidden');
      button.disabled = true;
      const currentPassword = password.value;
      password.value = '';
      try {
        const response = await this.requestLocalAccount(
          'regenerateLocalRecoveryCodes',
          '/api/asset-auth/local/recovery-codes/regenerate',
          {current_password: currentPassword}
        );
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.detail?.message || '无法重新生成恢复码。');
        if (!Array.isArray(data.recovery_codes) || data.recovery_codes.length === 0) {
          throw new Error('服务器未返回新的恢复码。');
        }
        this.renderLocalRecoveryCodes(data.recovery_codes);
      } catch (failure) {
        error.textContent = failure.message || '无法连接本地恢复服务。';
        error.classList.remove('hidden');
      } finally {
        button.disabled = false;
      }
    },

    handleLocalAccountSubmit: async function(event) {
      event.preventDefault();
      const form = event.target, button = form.querySelector('#localLoginSubmit'), error = form.querySelector('#localLoginError');
      if (form.dataset?.gwSubmitting === '1' || button?.disabled) return;
      const mod = window.GWLocalSetupModal || await this.loadLocalSetupModal();
      if (mod) return mod.submit(this, event);
      const secret = form.querySelector('#localPassword').value, confirmEl = form.querySelector('#localPasswordConfirm');
      error.classList.add('hidden');
      if (confirmEl && confirmEl.value !== secret) { error.textContent = '两次输入的密码不一致。'; error.classList.remove('hidden'); return; }
      if (form.dataset) form.dataset.gwSubmitting = '1';
      button.disabled = true; button.setAttribute('aria-busy', 'true');
      try {
        const setup = Boolean(this.authState.setup_required), payload = { username: form.querySelector('#localUsername').value.trim(), password: secret }, code = form.querySelector('#localBootstrapCode')?.value?.trim();
        if (setup && code) payload.bootstrap_code = code;
        const res = await this.requestLocalAccount(setup ? 'setupLocalAccount' : 'loginLocalAccount', setup ? '/api/asset-auth/local/setup' : '/api/asset-auth/local/login', payload), data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (setup && (res.status === 409 || data.detail?.code === 'LOCAL_ACCOUNT_EXISTS')) { this.authState.setup_required = false; this.authState.setup_bootstrap_available = false; await this.syncAuth({ quiet: true }).catch(() => {}); this.authState.setup_required = false; this.authState.setup_bootstrap_available = false; this.renderAccountModalContent(); document.getElementById('accountModalDialog')?.insertAdjacentHTML?.('afterbegin', `<p id="localAccountStatusBanner" role="status" class="mb-3 bay-inset p-2.5 rounded-lg border border-amber-500/30 gw-type-body-sm text-amber-200">${escapeHtml(data.detail?.message || '管理员已创建，请使用账号密码登录。')}</p>`); return; }
          throw new Error(data.detail?.message || '登录失败，请稍后重试。');
        }
        form.reset(); if (setup) { this.authState.setup_required = false; this.authState.setup_bootstrap_available = false; }
        if (Array.isArray(data.recovery_codes) && data.recovery_codes.length) { this.renderLocalRecoveryCodes(data.recovery_codes); return; }
        window.location.reload();
      } catch (failure) { if (form.dataset) form.dataset.gwSubmitting = '0'; error.textContent = failure.message || '无法连接本地登录服务。'; error.classList.remove('hidden'); button.disabled = false; button.setAttribute('aria-busy', 'false'); }
    },

    showLocalRecoveryReset: function() {
      this.renderLocalRecoveryResetForm(document.getElementById('accountModalDialog'));
    },

    renderLocalRecoveryResetForm: function(dialog) {
      if (!dialog) return;
      dialog.innerHTML = `
        <div class="flex items-center justify-between pb-3 mb-3 border-b border-white/10">
          <h3 class="gw-type-section font-bold text-slate-100">用恢复码重置密码</h3>
          <button type="button" aria-label="关闭恢复码重置" class="hw-btn text-slate-400" onclick="HardwareDeck.closeModal('accountModal')">关闭</button>
        </div>
        <p class="mb-3 gw-type-body-sm text-slate-400">输入账户名和一条未使用的恢复码。成功后旧会话将退出，恢复码只能使用一次。</p>
        <form id="localRecoveryResetForm" class="space-y-3" onsubmit="HardwareDeck.handleLocalRecoverySubmit(event)">
          <label class="block gw-type-body-md text-slate-300" for="localRecoveryUsername">账号</label>
          <input id="localRecoveryUsername" name="username" autocomplete="username" required minlength="3" maxlength="64" class="w-full bg-black/40 border border-white/20 rounded-lg p-2 text-slate-100">
          <label class="block gw-type-body-md text-slate-300" for="localRecoveryCode">恢复码</label>
          <input id="localRecoveryCode" name="recovery_code" autocomplete="off" required maxlength="128" spellcheck="false" class="w-full bg-black/40 border border-white/20 rounded-lg p-2 font-mono text-slate-100">
          <label class="block gw-type-body-md text-slate-300" for="localRecoveryNewPassword">新密码</label>
          <input id="localRecoveryNewPassword" name="new_password" type="password" autocomplete="new-password" required minlength="8" maxlength="128" pattern="(?=.*[A-Za-z])(?=.*[0-9]).{8,128}" class="w-full bg-black/40 border border-white/20 rounded-lg p-2 text-slate-100" placeholder="至少8位，包含字母和数字">
          <label class="block gw-type-body-md text-slate-300" for="localRecoveryConfirmPassword">确认新密码</label>
          <input id="localRecoveryConfirmPassword" type="password" autocomplete="new-password" required minlength="8" maxlength="128" class="w-full bg-black/40 border border-white/20 rounded-lg p-2 text-slate-100">
          <p id="localRecoveryError" role="alert" class="gw-type-body-sm text-red-300 hidden"></p>
          <div class="flex items-center justify-between gap-3">
            <button type="button" class="hw-btn" onclick="HardwareDeck.renderLocalAccountForm(document.getElementById('accountModalDialog'))">返回登录</button>
            <button id="localRecoverySubmit" type="submit" class="hw-btn hw-btn-gold">重置密码</button>
          </div>
        </form>`;
    },

    handleLocalRecoverySubmit: async function(event) {
      event.preventDefault();
      const form = event.target;
      const error = form.querySelector('#localRecoveryError');
      const password = form.querySelector('#localRecoveryNewPassword').value;
      const confirmation = form.querySelector('#localRecoveryConfirmPassword').value;
      const button = form.querySelector('#localRecoverySubmit');
      error.classList.add('hidden');
      if (password !== confirmation) {
        error.textContent = '两次输入的新密码不一致。';
        error.classList.remove('hidden');
        return;
      }
      button.disabled = true;
      try {
        const response = await this.requestLocalAccount(
          'resetLocalPassword',
          '/api/asset-auth/local/reset-password',
          {
            username: form.querySelector('#localRecoveryUsername').value.trim(),
            recovery_code: form.querySelector('#localRecoveryCode').value.trim(),
            new_password: password
          }
        );
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.detail?.message || '恢复码无效或已使用。');
        const dialog = document.getElementById('accountModalDialog');
        dialog.innerHTML = `
          <div class="space-y-4">
            <h3 class="gw-type-section font-bold text-slate-100">密码已重置</h3>
            <p role="status" class="gw-type-body-sm text-slate-300">所有旧会话已退出。请使用新密码重新登录。</p>
            <button type="button" class="hw-btn hw-btn-gold w-full" onclick="HardwareDeck.renderLocalAccountForm(document.getElementById('accountModalDialog'))">返回登录</button>
          </div>`;
      } catch (failure) {
        error.textContent = failure.message || '无法连接本地恢复服务。';
        error.classList.remove('hidden');
        button.disabled = false;
      }
    },

    renderLocalRecoveryCodes: function(codes) {
      const dialog = document.getElementById('accountModalDialog');
      if (!dialog) return;
      const items = codes.map(code => `<li class="rounded bg-black/40 border border-white/10 px-2 py-1"><code>${escapeHtml(code)}</code></li>`).join('');
      dialog.innerHTML = `
        <div class="space-y-3">
          <h3 class="gw-type-section font-bold text-slate-100">请保存本次恢复码</h3>
          <p class="gw-type-body-sm text-amber-200">这些恢复码只显示一次。请保存或打印；每条只能使用一次。</p>
          <ol id="localRecoveryCodes" class="grid grid-cols-2 gap-1 font-mono gw-type-body-sm text-slate-100">${items}</ol>
          <div class="flex flex-wrap gap-2">
            <button id="localRecoveryCopyAll" type="button" class="hw-btn" onclick="HardwareDeck.copyRecoveryCodes(document.getElementById('localRecoveryCodes'), this, document.getElementById('localRecoveryCopyStatus'))">复制全部</button>
            <button id="localRecoveryRegenerate" type="button" class="hw-btn" onclick="HardwareDeck.confirmLocalRecoveryCodeRegeneration()">重新生成</button>
          </div>
          <p id="localRecoveryCopyStatus" class="gw-type-body-sm text-slate-300" role="status" aria-live="polite"></p>
          <form id="localRecoveryRegenerationForm" class="hidden space-y-2" onsubmit="HardwareDeck.handleLocalRecoveryCodeRegeneration(event)">
            <label class="block gw-type-body-sm text-slate-300" for="localRecoveryCurrentPassword">当前账户密码</label>
            <input id="localRecoveryCurrentPassword" name="current_password" type="password" autocomplete="current-password" required maxlength="128" class="w-full bg-black/40 border border-white/20 rounded-lg p-2 text-slate-100" placeholder="输入当前账户密码">
            <p id="localRecoveryRegenerationError" class="gw-type-body-sm text-red-300 hidden" role="alert"></p>
            <button type="submit" class="hw-btn hw-btn-gold">确认重新生成</button>
          </form>
          <label class="flex items-center gap-2 gw-type-body-sm text-slate-300"><input id="localRecoverySaved" type="checkbox" onchange="HardwareDeck.handleRecoveryCodeAcknowledgement()">我已保存这些恢复码</label>
          <button id="localRecoveryContinue" type="button" disabled class="hw-btn hw-btn-gold w-full opacity-50 cursor-not-allowed" onclick="window.location.reload()">保存后继续登录</button>
        </div>`;
    },

    /**
     * QIN-633: 受信本机首启一次性恢复码安全展示。
     *
     * 空库首次建立本机所有者后，系统生成不可知随机密码并随票据兑换返回 8 个恢复码。
     * 本方法向用户一次性安全展示恢复码列表，要求勾选保存确认后方可关闭弹窗进入工作台；
     * 绝不要求输入当前密码、绝不触发创建管理员或认领表单。
     */
    renderTrustedLocalRecoveryCodes: function(codes) {
      if (!Array.isArray(codes) || codes.length === 0) return false;
      const dialog = this.ensureAccountModal();
      if (!dialog) return false;
      const items = codes.map(code => `<li class="rounded bg-black/40 border border-white/10 px-2 py-1"><code>${escapeHtml(code)}</code></li>`).join('');
      dialog.innerHTML = `
        <div class="space-y-3" data-gw-trusted-recovery="true">
          <h3 class="gw-type-section font-bold text-slate-100">本机管理员已建立 · 请妥善保存恢复码</h3>
          <p class="gw-type-body-sm text-amber-200">
            本机所有者已免密直入。这些恢复码只显示一次；若日后本机环境失效，可使用恢复码重置密码以恢复管理权。
          </p>
          <ol id="localRecoveryCodes" class="grid grid-cols-2 gap-1 font-mono gw-type-body-sm text-slate-100">${items}</ol>
          <div class="flex flex-wrap gap-2">
            <button id="localRecoveryCopyAll" type="button" class="hw-btn" onclick="HardwareDeck.copyRecoveryCodes(document.getElementById('localRecoveryCodes'), this, document.getElementById('localRecoveryCopyStatus'))">复制全部</button>
          </div>
          <p id="localRecoveryCopyStatus" class="gw-type-body-sm text-slate-300" role="status" aria-live="polite"></p>
          <label class="flex items-center gap-2 gw-type-body-sm text-slate-300">
            <input id="localRecoverySaved" type="checkbox" data-floating-ignore-draft="true" data-no-draft="true" onchange="HardwareDeck.handleRecoveryCodeAcknowledgement()">
            我已妥善保存这些恢复码
          </label>
          <button id="localRecoveryContinue" type="button" disabled class="hw-btn hw-btn-gold w-full opacity-50 cursor-not-allowed" data-floating-close onclick="HardwareDeck.finishTrustedLocalRecovery(); HardwareDeck.closeModal('accountModal')">
            已保存，进入工作台
          </button>
        </div>`;
      this.openModal('accountModal');
      return true;
    },

    copyRecoveryCodes: async function(list, button, status) {
      if (!list || !button) return false;
      const text = Array.from(list.querySelectorAll('li'), item => item.textContent.trim()).join('\n');
      if (!text) return false;
      let copied = false;
      try {
        const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : null;
        if (clipboard && typeof clipboard.writeText === 'function') {
          await clipboard.writeText(text);
          copied = true;
        }
      } catch (_) {
        // 不安全上下文或浏览器权限可能拒绝 Clipboard API，继续尝试传统复制。
      }
      if (!copied && typeof document.execCommand === 'function') {
        let textarea;
        try {
          textarea = document.createElement('textarea');
          textarea.value = text;
          textarea.setAttribute('readonly', '');
          textarea.style.position = 'fixed';
          textarea.style.left = '-9999px';
          document.body.appendChild(textarea);
          textarea.select();
          copied = document.execCommand('copy') === true;
        } catch (_) {
          copied = false;
        } finally {
          if (textarea) textarea.remove();
        }
      }
      if (copied) {
        button.textContent = '已复制';
        if (status) status.textContent = '已复制';
        window.setTimeout(() => {
          if (button.textContent === '已复制') button.textContent = '复制全部';
          if (status && status.textContent === '已复制') status.textContent = '';
        }, 1500);
        return true;
      }
      try {
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(list);
        selection.removeAllRanges();
        selection.addRange(range);
      } catch (_) {
        // 仍告知用户手动选择恢复码，避免静默失败。
      }
      if (status) status.textContent = '无法自动复制，恢复码已选中，请按 Ctrl+C 手动复制。';
      return false;
    },

    confirmLocalRecoveryCodeRegeneration: function() {
      if (!window.confirm('确认重新生成？旧码将全部作废。')) return;
      const form = document.getElementById('localRecoveryRegenerationForm');
      if (!form) return;
      form.classList.remove('hidden');
      const password = form.querySelector('#localRecoveryCurrentPassword');
      if (password) password.focus();
    },

    handleLocalRecoveryCodeRegeneration: async function(event) {
      event.preventDefault();
      const form = event.target;
      const password = form.querySelector('#localRecoveryCurrentPassword');
      const error = document.getElementById('localRecoveryRegenerationError');
      const button = form.querySelector('button[type="submit"]');
      if (!password || !button || !error) return;
      error.classList.add('hidden');
      button.disabled = true;
      const currentPassword = password.value;
      password.value = '';
      try {
        const response = await this.requestLocalAccount(
          'regenerateLocalRecoveryCodes',
          '/api/asset-auth/local/recovery-codes/regenerate',
          {current_password: currentPassword}
        );
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.detail?.message || '无法重新生成恢复码。');
        if (!Array.isArray(data.recovery_codes) || data.recovery_codes.length === 0) {
          throw new Error('服务器未返回新的恢复码。');
        }
        this.renderLocalRecoveryCodes(data.recovery_codes);
      } catch (failure) {
        error.textContent = failure.message || '无法连接本地恢复服务。';
        error.classList.remove('hidden');
      } finally {
        button.disabled = false;
      }
    },

    handleRecoveryCodeAcknowledgement: function() {
      const checkbox = document.getElementById('localRecoverySaved');
      const button = document.getElementById('localRecoveryContinue');
      if (!checkbox || !button) return;
      button.disabled = !checkbox.checked;
      button.classList.toggle('opacity-50', button.disabled);
      button.classList.toggle('cursor-not-allowed', button.disabled);
    },

    handleRecoveryCodeRegeneration: async function(event) {
      event.preventDefault();
      const form = event.target;
      const error = document.getElementById('settingsRecoveryError');
      const password = form.querySelector('#settingsRecoveryCurrentPassword').value;
      const button = form.querySelector('button[type="submit"]');
      error.classList.add('hidden');
      button.disabled = true;
      try {
        const response = await this.requestLocalAccount(
          'regenerateLocalRecoveryCodes',
          '/api/asset-auth/local/recovery-codes/regenerate',
          {current_password: password}
        );
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.detail?.message || '无法重新生成恢复码。');
        const list = document.getElementById('settingsRecoveryCodeList');
        list.innerHTML = data.recovery_codes.map(code => `<li class="rounded bg-black/40 border border-white/10 px-2 py-1"><code>${escapeHtml(code)}</code></li>`).join('');
        const copyStatus = document.getElementById('settingsRecoveryCopyStatus');
        if (copyStatus) copyStatus.textContent = '';
        document.getElementById('settingsRecoveryCodes').classList.remove('hidden');
        form.reset();
      } catch (failure) {
        error.textContent = failure.message || '无法连接本地恢复服务。';
        error.classList.remove('hidden');
      } finally {
        button.disabled = false;
      }
    },

    dismissRecoveryCodes: function() {
      const container = document.getElementById('settingsRecoveryCodes');
      const list = document.getElementById('settingsRecoveryCodeList');
      const copyStatus = document.getElementById('settingsRecoveryCopyStatus');
      if (list) list.replaceChildren();
      if (copyStatus) copyStatus.textContent = '';
      if (container) container.classList.add('hidden');
    },

    handleLoginSubmit: async function(e) {
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      const errEl = document.getElementById('hwLoginErrorMsg');
      const submitBtn = document.getElementById('hwLoginSubmitBtn');
      const showError = message => {
        if (errEl) {
          errEl.textContent = message;
          errEl.classList.remove('hidden');
        }
      };

      // 本仓不接收、不传输用户名与密码：凭据只在 IdP 页面输入。
      if (!this.authState.login_available) {
        showError(this.authState.reason || '外部 IdP 未配置或不可用，当前无法登录。');
        return;
      }
      if (errEl) errEl.classList.add('hidden');
      if (submitBtn) { submitBtn.disabled = true; submitBtn.setAttribute('aria-busy', 'true'); submitBtn.textContent = '正在跳转到身份提供商...'; }

      try {
        const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)('/api/asset-auth/login', {
          method: 'POST',
          credentials: 'same-origin'
        });
        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
          const detail = data && data.detail;
          const code = detail && typeof detail === 'object' ? detail.code : '';
          const message = detail && typeof detail === 'object' ? detail.message : '';
          if (res.status === 409) {
            // 已登录：刷新状态即可，不视为失败。
            await this.syncAuth();
            this.renderAccountModalContent();
            return;
          }
          if (window.GWDegradation && typeof window.GWDegradation.statusKind === 'function') {
            const kind = window.GWDegradation.statusKind(res.status, detail);
            if (kind === 'not_integrated') throw new Error('认证服务未接入（未纳入当前切片）。');
            if (kind === 'service_unavailable') throw new Error('认证服务暂不可用，请稍后重试。');
          }
          throw new Error(message || '发起登录失败（HTTP ' + res.status + '）。');
        }
        if (!data.authorization_url) {
          throw new Error('后端未返回授权地址，无法跳转登录。');
        }
        // 跳转到 IdP；授权码回调由后端 /api/asset-auth/callback 处理。
        window.location.assign(data.authorization_url);
      } catch (err) {
        showError(err && err.message ? err.message : '发起登录失败。');
        if (submitBtn) { submitBtn.disabled = false; submitBtn.setAttribute('aria-busy', 'false'); submitBtn.textContent = '使用外部身份提供商登录'; }
      }
    },

    /** 读取回调失败标记（?auth_error=<code>）并在界面明示原因。 */
    consumeAuthError: function() {
      let code = '';
      try {
        const params = new URLSearchParams(window.location.search || '');
        code = params.get('auth_error') || '';
        if (code) {
          params.delete('auth_error');
          const query = params.toString();
          window.history.replaceState({}, '', window.location.pathname + (query ? '?' + query : '') + window.location.hash);
        }
      } catch (e) {
        return '';
      }
      if (!code) return '';
      const messages = {
        state_mismatch: '登录校验失败：state 与本次会话不匹配，已拒绝本次登录。',
        state_expired: '登录流程已过期或已被使用，请重新发起登录。',
        token_exchange_failed: '与身份提供商交换令牌失败，请稍后重试。',
        missing_id_token: '身份提供商未返回 id_token，已拒绝登录。',
        id_token_rejected: '身份令牌校验未通过（签名/iss/aud/exp/nonce 或组映射），已拒绝登录。',
        oidc_unavailable: '认证服务暂不可用，请稍后重试。',
        invalid_callback: '回调参数不完整，已拒绝登录。'
      };
      const message = messages[code] || ('登录失败（' + code + '）。');
      try {
        if (window.alert) window.alert(message);
      } catch (e) { /* 静默：提示失败不影响页面 */ }
      return message;
    },

    handleLogout: async function() {
      try {
        await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)('/api/asset-auth/logout', {
          method: 'POST',
          credentials: 'same-origin'
        });
      } catch (e) {
        // 网络异常也继续刷新状态：以服务端返回的实际情况为准。
      }
      this.authState.principal = null;
      this.authState.authenticated = false;
      this.authState.logout_available = false;
      await this.syncAuth();
      this.renderAccountModalContent();
    },

    // 6. Real Team & Member Management (/api/asset-auth/teams & /static/pages/assets.html & /static/pages/collab.html)
    openTeamModal: async function() {
      let modal = document.getElementById('teamModal');
      if (!modal) {
        modal = document.createElement('div');
        modal.id = 'teamModal';
        modal.className = 'hw-modal-backdrop';
        modal.innerHTML = `
          <div class="hw-modal-dialog w-[480px] p-4 text-slate-200" id="teamModalDialog"></div>
        `;
        document.body.appendChild(modal);
      }

      this.renderTeamModalSkeleton();
      this.openModal('teamModal');
      await this.loadTeamModalData();
    },

    renderTeamModalSkeleton: function() {
      const dialog = document.getElementById('teamModalDialog') || document.querySelector('#teamModal .hw-modal-dialog');
      if (!dialog) return;

      dialog.innerHTML = `
        <div class="flex items-center justify-between pb-2 mb-3 border-b border-white/10">
          <div class="flex items-center space-x-2">
            <i data-lucide="users" class="w-4 h-4 text-[#dfc384]"></i>
            <h3 class="gw-type-section font-bold text-slate-100">团队与协同席位治理</h3>
          </div>
          <button type="button" class="btn-hw-round text-slate-400 hover:text-white" onclick="HardwareDeck.closeModal('teamModal')" aria-label="关闭"><span class="btn-hw-round-inner"><i data-lucide="x" class="w-4 h-4"></i></span></button>
        </div>

        <div class="space-y-3 gw-type-body-sm">
          <!-- 路由快捷直达看板 -->
          <div class="grid grid-cols-2 gap-2">
            <a href="/static/pages/collab.html" class="bay-inset p-2 rounded-xl flex items-center justify-between group hover:border-[#dfc384]/40 transition border border-white/5">
              <div class="flex items-center space-x-2">
                <div class="w-6 h-6 rounded bg-[#dfc384]/15 border border-[#dfc384]/30 flex items-center justify-center text-[#eddab3]">
                  <i data-lucide="network" class="w-3.5 h-3.5"></i>
                </div>
                <div>
                  <div class="font-bold text-slate-200 group-hover:text-[#eddab3] transition">实时协同工作台</div>
                  <div class="gw-type-body-sm font-mono text-slate-400">/static/pages/collab.html</div>
                </div>
              </div>
              <i data-lucide="chevron-right" class="w-3.5 h-3.5 text-slate-500 group-hover:text-[#eddab3] transition"></i>
            </a>

            <a href="/static/pages/assets.html" class="bay-inset p-2 rounded-xl flex items-center justify-between group hover:border-[#dfc384]/40 transition border border-white/5">
              <div class="flex items-center space-x-2">
                <div class="w-6 h-6 rounded bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center text-cyan-300">
                  <i data-lucide="shield-alert" class="w-3.5 h-3.5"></i>
                </div>
                <div>
                  <div class="font-bold text-slate-200 group-hover:text-cyan-300 transition">权限与团队审批</div>
                  <div class="gw-type-body-sm font-mono text-slate-400">/static/pages/assets.html</div>
                </div>
              </div>
              <i data-lucide="external-link" class="w-3.5 h-3.5 text-slate-500 group-hover:text-cyan-300 transition"></i>
            </a>
          </div>

          <!-- 动态成员/团队列表容器 -->
          <div id="teamModalList" class="space-y-2 max-h-60 overflow-y-auto pr-1">
            <div class="bay-inset p-3 rounded-xl gw-type-body-sm font-mono text-slate-400 flex items-center justify-center space-x-2">
              <div class="w-3 h-3 border-2 border-[#dfc384] border-t-transparent rounded-full animate-spin"></div>
              <span>正在向真实后端同步团队与席位 (/api/asset-auth/teams)...</span>
            </div>
          </div>

          <div class="pt-2 border-t border-white/10 flex items-center justify-between gw-type-body-sm font-mono text-slate-500">
            <span>预期路由: /api/asset-auth/teams · /api/asset-auth/users（未接入时下方明示）</span>
            <button type="button" class="hw-btn px-3 py-1.5 rounded-lg gw-type-body-md font-mono text-slate-400 hover:text-white" onclick="HardwareDeck.closeModal('teamModal')">关闭</button>
          </div>
        </div>
      `;

      if (window.lucide) window.lucide.createIcons();
    },

    loadTeamModalData: async function(targetId) {
      const targets = targetId ? [targetId] : ['panelTeamList', 'teamModalList'];
      const containers = targets.map(id => document.getElementById(id)).filter(Boolean);
      if (containers.length === 0) return;
      const degradation = window.GWDegradation;
      containers.forEach(c => {
        if (c.id === 'panelTeamList') {
          c.removeAttribute('data-gw-degradation');
          c.textContent = '正在读取团队和席位…';
        }
      });

      const renderNotice = (kind, status) => {
        const isUnavailable = kind === 'service_unavailable';
        const html = `
          <div class="bay-inset p-2.5 rounded-xl text-center gw-type-body-sm font-mono ${isUnavailable ? 'text-amber-300 border border-amber-500/30' : 'text-slate-400 border border-white/10'}" role="status" data-gw-degradation="${kind}">
            <i data-lucide="${isUnavailable ? 'cloud-off' : 'plug-zap'}" class="w-4 h-4 mx-auto mb-1 opacity-70" aria-hidden="true"></i>
            <span class="block">${isUnavailable ? '后端服务暂时不可用，请稍后重试' : '该功能尚未接入后端（未纳入当前切片）'}</span>
            <span class="block mt-0.5 gw-type-body-sm text-slate-500">/api/asset-auth/teams · /api/asset-auth/users（HTTP ${status}）</span>
          </div>`;
        containers.forEach(c => {
          if (c.id === 'panelTeamList') {
            c.dataset.gwDegradation = kind;
            c.textContent = isUnavailable || !status ? '暂时无法读取团队成员，请稍后刷新。' : '团队成员服务尚未接入。';
          } else {
            c.innerHTML = html;
          }
        });
        if (window.lucide) window.lucide.createIcons();
      };

      try {
        const [teamsRes, usersRes] = await Promise.all([
          (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)('/api/asset-auth/teams', { credentials: 'same-origin', cache: 'no-store' }),
          (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)('/api/asset-auth/users', { credentials: 'same-origin', cache: 'no-store' })
        ]);

        const teamsData = teamsRes.ok ? await teamsRes.json().catch(() => ({})) : await teamsRes.json().catch(() => ({}));
        const usersData = usersRes.ok ? await usersRes.json().catch(() => ({})) : await usersRes.json().catch(() => ({}));

        // 统一判定：路由不存在（404/501 无标准错误包）→ 未接入；503 → 暂不可用。
        const kindOf = (res, data) => (degradation
          ? degradation.statusKind(res.status, data && data.detail)
          : (res.ok ? 'ok' : 'not_integrated'));
        const teamsKind = kindOf(teamsRes, teamsData);
        const usersKind = kindOf(usersRes, usersData);
        const degradedKind = [teamsKind, usersKind].includes('service_unavailable')
          ? 'service_unavailable'
          : ([teamsKind, usersKind].every(k => k === 'not_integrated') ? 'not_integrated' : null);
        if (degradedKind) {
          renderNotice(degradedKind, Math.max(teamsRes.status, usersRes.status));
          return;
        }

        const teams = Array.isArray(teamsData.teams) ? teamsData.teams : [];
        const users = Array.isArray(usersData.users) ? usersData.users : [];

        if (teams.length === 0 && users.length === 0) {
          // 接口已就绪但确实没有数据：真实空态，不伪造管理员席位。
          const emptyHtml = `
            <div class="bay-inset p-2.5 rounded-xl text-center gw-type-body-sm font-mono text-slate-400">
              <i data-lucide="users" class="w-4 h-4 mx-auto mb-1 text-slate-500" aria-hidden="true"></i>
              <span class="block">暂无团队与席位数据</span>
              <span class="block mt-0.5 gw-type-body-sm text-slate-500">接口已就绪；可前往 <a href="/static/pages/assets.html" class="text-[#dfc384] underline">资产管理页</a> 创建团队与成员。</span>
            </div>`;
          containers.forEach(c => c.innerHTML = emptyHtml);
          if (window.lucide) window.lucide.createIcons();
          return;
        }

        let html = '';
        // 只有后端确实给出运行态字段时才能声称在线/活跃；
        // 字段缺失时展示「未接入」，不得默认当作在线（用户裁决 #3）。
        const statusChip = (state) => (state === true || state === 'active' || state === 'online')
          ? { text: 'ACTIVE', cls: 'text-cyan-300', degrade: false }
          : { text: '未接入', cls: 'text-slate-500', degrade: true };

        if (teams.length > 0) {
          html += `<div class="gw-type-body-sm font-mono text-[#dfc384] font-bold mb-1">团队空间 (${teams.length})</div>`;
          teams.forEach(team => {
            const chip = statusChip(team.status);
            html += `
              <div class="bay-inset p-2 rounded-xl flex items-center justify-between mb-1.5 border border-white/5">
                <div>
                  <div class="font-bold text-slate-200 gw-type-body-sm">${team.name}</div>
                  <div class="gw-type-body-sm font-mono text-slate-400">成员数: ${team.member_count || (team.members || []).length || 0}</div>
                </div>
                <span class="gw-type-body-sm font-mono ${chip.cls}"${chip.degrade ? ' data-gw-degradation="not_integrated"' : ''}>${chip.text}</span>
              </div>
            `;
          });
        }
        if (users.length > 0) {
          html += `<div class="gw-type-body-sm font-mono text-[#dfc384] font-bold mt-2 mb-1">系统席位与成员 (${users.length})</div>`;
          users.forEach(u => {
            const chip = statusChip(u.online);
            const initial = (u.display_name || u.username || 'U').substring(0, 2).toUpperCase();
            html += `
              <div class="bay-inset p-2 rounded-xl flex items-center justify-between mb-1.5 border border-white/5">
                <div class="flex items-center space-x-2">
                  <div class="w-6 h-6 rounded-full bg-slate-800 border border-white/10 text-[#eddab3] font-bold flex items-center justify-center gw-type-body-sm">${initial}</div>
                  <div>
                    <div class="font-bold text-slate-200 gw-type-body-sm">${u.display_name || u.username}</div>
                    <div class="gw-type-body-sm font-mono text-slate-500">${u.username} · ${u.role}</div>
                  </div>
                </div>
                <span class="gw-type-body-sm font-mono ${chip.cls}"${chip.degrade ? ' data-gw-degradation="not_integrated"' : ''}>${chip.text}</span>
              </div>
            `;
          });
        }

        containers.forEach(c => c.innerHTML = html);
        if (window.lucide) window.lucide.createIcons();
      } catch (e) {
        // 网络层失败：显式说明未接入，不得声称「单机席位已就绪」。
        renderNotice('not_integrated', 0);
      }
    },

    // 7. Real Settings Route Navigation (/static/pages/settings.html)
    openSettingsModal: function() {
      window.location.href = '/static/pages/settings.html';
    },

    renderSettingsModalContent: function() {
      const modal = document.getElementById('settingsModal');
      if (!modal) return;

      modal.innerHTML = `
        <div class="hw-modal-dialog w-[500px] p-4 text-slate-200">
          <div class="flex items-center justify-between pb-2 mb-3 border-b border-white/10">
            <div class="flex items-center space-x-2">
              <i data-lucide="settings" class="w-4 h-4 text-[#dfc384]"></i>
              <h3 class="gw-type-section font-bold text-slate-100">系统与工程参数控制中心</h3>
            </div>
            <button type="button" class="btn-hw-round text-slate-400 hover:text-white" onclick="HardwareDeck.closeModal('settingsModal')" aria-label="关闭"><span class="btn-hw-round-inner"><i data-lucide="x" class="w-4 h-4"></i></span></button>
          </div>

          <div class="space-y-3 gw-type-body-sm">
            <!-- 原版系统三大真实设置入口 -->
            <div class="gw-type-body-sm font-mono text-[#dfc384] font-bold">核心配置入口</div>
            <div class="grid grid-cols-3 gap-2">
              <a href="/static/pages/settings.html?section=api-settings" class="bay-inset p-2.5 rounded-xl flex flex-col justify-between group hover:border-[#dfc384]/50 transition border border-white/5">
                <div class="flex items-center space-x-1.5 mb-1 text-slate-100 group-hover:text-[#dfc384] transition">
                  <i data-lucide="key" class="w-3.5 h-3.5 text-[#dfc384]"></i>
                  <span class="font-bold gw-type-body-sm">API 设置</span>
                </div>
                <div class="gw-type-body-sm font-mono text-slate-400 leading-tight">大模型 Key 与 CLI 管理</div>
                <div class="mt-2 flex items-center justify-between gw-type-body-sm font-mono text-slate-500">
                  <span>/api-settings</span>
                  <i data-lucide="external-link" class="w-2.5 h-2.5"></i>
                </div>
              </a>

              <a href="/static/pages/settings.html" class="bay-inset p-2.5 rounded-xl flex flex-col justify-between group hover:border-amber-400/50 transition border border-white/5">
                <div class="flex items-center space-x-1.5 mb-1 text-slate-100 group-hover:text-amber-300 transition">
                  <i data-lucide="sliders" class="w-3.5 h-3.5 text-amber-400"></i>
                  <span class="font-bold gw-type-body-sm">通用偏好</span>
                </div>
                <div class="gw-type-body-sm font-mono text-slate-400 leading-tight">启动页、语言、主题与提示词快照</div>
                <div class="mt-2 flex items-center justify-between gw-type-body-sm font-mono text-slate-500">
                  <span>/settings</span>
                  <i data-lucide="external-link" class="w-2.5 h-2.5"></i>
                </div>
              </a>
            </div>


            <div class="pt-2 border-t border-white/10 flex items-center justify-between">
              <span class="gw-type-body-sm font-mono text-slate-500">系统模式: 曜石香槟钛金拟物硬件总线 (v2.0)</span>
              <button type="button" class="hw-btn px-3 py-1.5 rounded-lg gw-type-body-md font-mono text-slate-400 hover:text-white" onclick="HardwareDeck.closeModal('settingsModal')">完成</button>
            </div>
          </div>
        </div>
      `;

      if (window.lucide) window.lucide.createIcons();
    },

    saveSettingsConfig: function() {
      this.closeModal('settingsModal');
    },

    // 6. Global Init
    init: function() {
      this.bindAccountEntry();
      this.initClock();
      // 先同步认证，再启动受保护遥测；未认证时保留显式未知状态。
      this.consumeAuthError();
      // 受信本机首启：等票据兑换有结论后再读状态，避免误弹设置弹窗。
      this.awaitTrustedLocal().then(() => {
        this.syncAuth().then(() => {
          this.initVUMeters();
          this.syncOnlineStatus();
          this.syncStageProgress();
        });
      });

      window.FloatingDismissal?.scan();
    },

    refreshForRoute: async function() {
      // SPA 路由替换顶栏节点后，单次初始化创建的 timer 会指向已脱离文档的旧节点。
      this.initClock();
      const canRead = authGate.canRead('/api/observability/health');
      const cache = this.telemetryCache || {};
      const hasCache = Boolean(canRead && (cache.online || cache.vu || cache.gpu));
      if (hasCache) {
        if (cache.online) this.applyOnlineStatus(cache.online.kind, cache.online.detail);
        if (cache.vu) this.applyVUMeterReading(cache.vu.cpu, cache.vu.mem);
        if (cache.gpu) this.applyGpuTelemetry(cache.gpu);
        if (cache.pipeline) this.applyPipelineReadouts(cache.pipeline);
        await Promise.all([
          this.syncTelemetry({ silent: true }),
          this.syncOnlineStatus({ silent: true })
        ]);
        return;
      }
      await Promise.all([this.syncTelemetry(), this.syncOnlineStatus()]);
    }
  };

  window.HardwareDeck = HardwareDeck;
  window.addEventListener('gw:route-loaded', () => HardwareDeck.refreshForRoute());

  // Auto initialize on DOMContentLoaded
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => HardwareDeck.init());
  } else {
    HardwareDeck.init();
  }
})(window);
