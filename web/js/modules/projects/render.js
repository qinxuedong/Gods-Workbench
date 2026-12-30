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

/** 项目中心视图渲染与筛选 */
(function (global) {
  'use strict';
  const gw = (global.GW = global.GW || {});
  const registry = (gw._projectsModules = gw._projectsModules || {});
  registry.createRender = function createRender(ctx) {
    const { state, shared, load, syncAssetScale } = ctx;
    const { esc, escHtml, degradationNoticeHtml, getProjectTypeMeta, resolveProjectWorkspaceDisplay, assetScaleMeta, progressMeta, getProjectStage, formatTime, rawNumber } = shared;
  function getFilteredProjects() {
    return state.projects.filter(p => {
      // 本地生命周期状态二次校验 (若后端接口未过滤)
      if (state.filterScope === 'trash' && !p.deleted_at && !state.projects.every(item => item.deleted_at != null)) {
        // 如果是从后端特定接口获取，不做严格排他
      }
      // 类别过滤
      if (state.filterType !== 'all' && p.project_type !== state.filterType) {
        return false;
      }
      // 检索词
      if (state.searchQuery) {
        const q = state.searchQuery.toLowerCase();
        const matchName = (p.name || '').toLowerCase().includes(q);
        const matchType = (p.project_type || '').toLowerCase().includes(q);
        if (!matchName && !matchType) return false;
      }
      return true;
    });
  }

  // 单击选中项目

  function renderCardHtml(p) {
    const isSelected = state.activeProjectId === p.id;
    const isDeleted = Boolean(p.deleted_at || state.filterScope === 'trash');
    const isArchived = Boolean(p.archived_at || state.filterScope === 'archived');
    const typeMeta = getProjectTypeMeta(p.project_type);
    const scaleMeta = assetScaleMeta(p);
    const stageBadge = p.stage === 'review' ? '待审阅' : (p.stage === 'storyboard' ? '分镜中' : (p.stage === 'planning' ? '概念规划' : '制作中'));
    const progress = Number(p.progress) || 0;
    const coverUrl = String(p.cover_media_url || p.cover_url || '').trim();

    // 双轨总进度条计算规则
    const scriptProgress = Math.min(100, Math.round(progress * 1.25));
    const prodProgress = Math.max(0, Math.min(100, Math.round(progress * 0.85)));

    // 64px * 64px 紧凑拟物方形封面
    const thumbnailHtml = coverUrl
      ? `<div class="w-[64px] h-[64px] rounded-lg overflow-hidden bg-black/80 border border-white/10 shrink-0 relative shadow-inner">
           <img src="${esc(coverUrl)}" alt="${esc(p.name)}" class="w-full h-full object-cover" loading="lazy" onerror="this.parentElement.innerHTML='<div class=\\'w-full h-full flex items-center justify-center bg-black/60\\'><i data-lucide=\\'${typeMeta.iconName}\\' class=\\'w-5 h-5 ${typeMeta.colorClass}\\'></i></div>'; window.lucide?.createIcons();">
           <div class="absolute top-0.5 left-0.5 bg-black/75 backdrop-blur-[2px] p-0.5 rounded border border-white/10">
             <i data-lucide="${typeMeta.iconName}" class="w-2.5 h-2.5 ${typeMeta.colorClass}"></i>
           </div>
         </div>`
      : `<div class="w-[64px] h-[64px] rounded-lg bg-[#07090e] border border-white/10 shrink-0 relative flex items-center justify-center shadow-inner">
           <i data-lucide="${typeMeta.iconName}" class="w-5 h-5 ${typeMeta.colorClass}"></i>
           <div class="absolute top-0.5 left-0.5 bg-black/75 backdrop-blur-[2px] p-0.5 rounded border border-white/10">
             <i data-lucide="${typeMeta.iconName}" class="w-2.5 h-2.5 ${typeMeta.colorClass}"></i>
           </div>
         </div>`;

    // 状态徽章
    let statusBadgeHtml = `
      <span class="gw-type-body-sm font-mono px-1 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 flex items-center space-x-0.5 shrink-0">
        <span class="w-1 h-1 rounded-full bg-emerald-400 shadow-[0_0_4px_#34d399] animate-pulse"></span>
        <span>${stageBadge}</span>
      </span>
    `;
    if (isDeleted) {
      statusBadgeHtml = `
        <span class="gw-type-body-sm font-mono px-1 py-0.5 rounded-full bg-red-500/15 text-red-400 border border-red-500/30 flex items-center space-x-0.5 shrink-0">
          <span class="w-1 h-1 rounded-full bg-red-400 shadow-[0_0_4px_#ef4444]"></span>
          <span>统一回收站</span>
        </span>
      `;
    } else if (isArchived) {
      statusBadgeHtml = `
        <span class="gw-type-body-sm font-mono px-1 py-0.5 rounded-full bg-amber-500/15 text-amber-400 border border-amber-500/30 flex items-center space-x-0.5 shrink-0">
          <span class="w-1 h-1 rounded-full bg-amber-400 shadow-[0_0_4px_#f59e0b]"></span>
          <span>已归档只读</span>
        </span>
      `;
    }

    return `
    <!-- PROJECT CARD: 严格固定高度 240px，黑金拟物机架 -->
    <div class="champagne-card project-card-item flex flex-col justify-between p-2.5 carbon-mesh-bg hover:border-[#dfc384]/60 transition group relative overflow-hidden ${isSelected ? 'active' : ''} ${isDeleted ? 'opacity-85' : ''}"
         style="height: 240px; max-height: 240px; min-height: 240px; box-sizing: border-box;"
         data-project-id="${esc(p.id)}"
         onclick="WorkbenchProjects.selectProject('${esc(p.id)}')"
         ondblclick="WorkbenchProjects.openProject('${esc(p.id)}', 'workshop')"
         title="单击选中工程，双击或按 [ · ] 键进入影视工坊">

      <!-- 1. 顶部：64px微型海报 + 标题、状态、四格技术嵌槽 + 优先级旋钮 -->
      <div class="flex items-start justify-between pb-1 border-b border-white/5 shrink-0">
        <div class="flex items-start space-x-2 min-w-0 flex-1">
          ${thumbnailHtml}

          <div class="min-w-0 flex-1 pr-1">
            <div class="flex items-center space-x-1 flex-wrap gap-y-0.5">
              <h3 class="gw-type-section text-slate-100 group-hover:text-[#eddab3] truncate max-w-[150px]">${esc(p.name)}</h3>
              ${statusBadgeHtml}
              <span class="gw-type-body-sm font-mono px-1 py-0.5 rounded bg-black/60 border border-white/10 text-[#fae2c8] shrink-0">ACEScg</span>
            </div>

            <!-- 故事描述（1行截断以适应240px高度） -->
            <p class="gw-type-body-md text-slate-300 mt-0.5 font-normal">
              ${esc(p.description || '剧本大纲与镜头工程深度贯通，支持实时微调与母版渲染。')}
            </p>

            <!-- 四格微型嵌槽 -->
            <div class="grid grid-cols-4 gap-1 mt-1">
              <div class="bay-inset px-1 py-0.5 rounded flex flex-col justify-center">
                <span class="gw-type-body-sm font-mono text-slate-400 leading-tight">镜头规模</span>
                <span class="gw-type-body-sm font-mono font-bold text-[#eddab3] leading-tight">${(rawNumber(p.scenes) === null || rawNumber(p.shots) === null) ? '—' : `${rawNumber(p.scenes)}场/${rawNumber(p.shots)}镜`}</span>
              </div>
              <div class="bay-inset px-1 py-0.5 rounded flex flex-col justify-center min-w-0">
                <span class="gw-type-body-sm font-mono text-slate-400 leading-tight whitespace-nowrap">资产规模</span>
                <span class="${scaleMeta.cls}" data-gw-asset-scale data-project-id="${esc(p.id)}"${scaleMeta.degradation ? ` data-gw-degradation="${scaleMeta.degradation}"` : ''} title="${esc(scaleMeta.title)}">${esc(scaleMeta.text)}</span>
              </div>
              <div class="bay-inset px-1 py-0.5 rounded flex flex-col justify-center">
                <span class="gw-type-body-sm font-mono text-slate-400 leading-tight">算力集群</span>
                <span class="gw-type-body-sm font-mono font-bold text-slate-500 leading-tight" data-gw-gpu-cluster data-gw-degradation="not_integrated" title="真实数据源：GET /api/observability/health 的 gpu_telemetry">未接入</span>
              </div>
              <div class="bay-inset px-1 py-0.5 rounded flex flex-col justify-center">
                <span class="gw-type-body-sm font-mono text-slate-400 leading-tight">更新时间</span>
                <span class="gw-type-body-sm font-mono font-bold text-slate-300 leading-tight">${formatTime(p.updated_at)}</span>
              </div>
            </div>
          </div>
        </div>

        <!-- 优先级旋钮 -->
        <div class="hw-mini-knob-box shrink-0 pl-1 flex flex-col items-center justify-center">
          <div class="hw-mini-knob w-6 h-6">
            <div class="hw-mini-knob-arc" style="transform: rotate(${Math.min(180, Math.round(progress * 1.8))}deg);"></div>
            <div class="hw-mini-knob-inner w-[1.125rem] h-[1.125rem] gw-type-body-sm">S${(p.id.slice(-1) || '1')}</div>
          </div>
          <span class="gw-type-body-sm font-mono text-[#dfc384] font-bold mt-0.5">PRIORITY</span>
        </div>
      </div>

      <!-- 2. 中部：双轨总进度条（剧本分镜进度 + 制片进度） -->
      <div class="my-0.5 py-1 px-2 rounded-lg bg-[#06080c]/95 border border-white/5 shrink-0">
        <div class="flex items-center justify-between mb-0.5 gw-type-body-sm font-mono">
          <div class="flex items-center space-x-1">
            <i data-lucide="sliders" class="w-2.5 h-2.5 text-[#dfc384]"></i>
            <span class="font-bold text-[#eddab3]r">双轨流水线电平</span>
          </div>
          <span class="text-slate-400">综合: <strong class="text-emerald-400 font-bold">${progress}%</strong></span>
        </div>

        <div class="grid grid-cols-2 gap-2">
          <!-- 轨道 1: 剧本分镜进度 -->
          <div>
            <div class="flex items-center justify-between gw-type-body-sm font-mono mb-0.5">
              <span class="text-slate-400">① 剧本分镜进度</span>
              <span class="text-[#eddab3] font-bold">${scriptProgress}%</span>
            </div>
            <div class="hw-fader-track-horizontal w-full h-1 rounded-full bg-[#040508] border border-white/10 overflow-hidden relative">
              <div class="hw-fader-glow-bar h-full" style="width: ${scriptProgress}%; background: linear-gradient(90deg, #dfc384 0%, #f59e0b 100%);"></div>
            </div>
          </div>

          <!-- 轨道 2: 制片进度 -->
          <div>
            <div class="flex items-center justify-between gw-type-body-sm font-mono mb-0.5">
              <span class="text-slate-400">② 制片进度</span>
              <span class="text-cyan-300 font-bold">${prodProgress}%</span>
            </div>
            <div class="hw-fader-track-horizontal w-full h-1 rounded-full bg-[#040508] border border-white/10 overflow-hidden relative">
              <div class="hw-fader-glow-bar h-full" style="width: ${prodProgress}%; background: linear-gradient(90deg, #38bdf8 0%, #2dd4bf 100%);"></div>
            </div>
          </div>
        </div>
      </div>

      <!-- 3. 底部：主创席位 + 操作按钮组（工坊、监视、编辑、归档、删除/恢复） -->
      <div class="pt-0.5 border-t border-white/5 gw-card-footer flex items-center justify-between gap-1 min-w-0 shrink-0">
        <div class="flex items-center space-x-1 min-w-0 overflow-hidden">
          <span class="gw-type-body-sm font-mono text-slate-400 font-semibold whitespace-nowrap shrink-0" data-gw-card-footer-optional>主创:</span>
          <span class="gw-type-body-sm font-mono px-1 py-0.5 rounded bg-[#0a0c10] border border-white/10 text-slate-200 min-w-0 truncate" data-gw-card-footer-owner title="${esc(p.owner || 'admin')}">${esc(p.owner || 'admin')}</span>
          ${(() => {
            const wsMeta = resolveProjectWorkspaceDisplay(p);
            return `<span class="gw-type-body-sm font-mono gw-project-workspace-pill" data-gw-project-workspace data-project-id="${esc(p.id)}" data-workspace-mode="${esc(wsMeta.mode)}" title="${esc(wsMeta.title)}">${esc(wsMeta.shortText)}</span>`;
          })()}
          <span class="gw-type-body-sm font-mono px-1 py-0.5 rounded bg-[#0a0c10] border border-white/10 text-[#eddab3] shrink-0" data-gw-card-footer-optional>
            AURA
          </span>
          <span data-gw-artifact-version-slot data-project-id="${esc(p.id)}" class="flex items-center shrink-0" hidden></span>
        </div>

        <div class="flex items-center space-x-1 shrink-0">
          <!-- 生产入口组：非回收站项目可用 -->
          ${!isDeleted ? `
            <button class="hw-btn hw-btn-sm hw-btn-gold flex items-center space-x-0.5 cursor-pointer transition"
                    onclick="event.stopPropagation(); WorkbenchProjects.openProject('${esc(p.id)}', 'workshop')"
                    title="进入影视工坊">
              <i data-lucide="film" class="w-2.5 h-2.5"></i>
              <span data-gw-card-footer-label>工坊</span>
            </button>
            <button class="hw-btn hw-btn-sm flex items-center space-x-0.5 cursor-pointer transition"
                    onclick="event.stopPropagation(); WorkbenchProjects.openProject('${esc(p.id)}', 'production')"
                    title="进入制片监视器">
              <i data-lucide="sliders" class="w-2.5 h-2.5 text-cyan-300"></i>
              <span data-gw-card-footer-label>监视</span>
            </button>
            <!-- 新增：编辑按钮 -->
            <button class="hw-btn hw-btn-sm flex items-center space-x-0.5 cursor-pointer transition"
                    onclick="event.stopPropagation(); WorkbenchProjects.openEditProject('${esc(p.id)}')"
                    title="编辑项目信息与配置参数">
              <i data-lucide="edit-3" class="w-2.5 h-2.5 text-[#dfc384]"></i>
              <span data-gw-card-footer-label>编辑</span>
            </button>
            <!-- QIN-762：归档打包按钮 -->
            <button class="hw-btn hw-btn-sm flex items-center space-x-0.5 cursor-pointer transition"
                    onclick="event.stopPropagation(); WorkbenchProjects.openArchivePackageModal('${esc(p.id)}', '${esc(p.name)}')"
                    title="将项目打包为归档 ZIP 包">
              <i data-lucide="package" class="w-2.5 h-2.5 text-[#dfc384]"></i>
              <span data-gw-card-footer-label>打包</span>
            </button>
            <div class="h-2.5 w-px bg-white/10"></div>
          ` : ''}

          <!-- 生命周期治理组 -->
          ${isDeleted ? `
            <!-- 回收站恢复 -->
            <button class="hw-btn hw-btn-sm hw-btn-gold flex items-center space-x-0.5 cursor-pointer transition"
                    onclick="event.stopPropagation(); WorkbenchProjects.confirmAction('restore', '${esc(p.id)}', '${esc(p.name)}', ${p.version || 1})"
                    title="从统一回收站安全恢复该工程">
              <i data-lucide="rotate-ccw" class="w-2.5 h-2.5"></i>
              <span>恢复</span>
            </button>
          ` : `
            <!-- 归档 / 取消归档 -->
            ${isArchived ? `
              <button class="hw-btn hw-btn-sm flex items-center space-x-0.5 cursor-pointer transition"
                      onclick="event.stopPropagation(); WorkbenchProjects.confirmAction('unarchive', '${esc(p.id)}', '${esc(p.name)}', ${p.version || 1})"
                      title="取消归档">
                <i data-lucide="archive-restore" class="w-2.5 h-2.5 text-[#dfc384]"></i>
                <span>取消归档</span>
              </button>
            ` : `
              <button class="hw-btn hw-btn-sm flex items-center space-x-0.5 cursor-pointer transition"
                      onclick="event.stopPropagation(); WorkbenchProjects.confirmAction('archive', '${esc(p.id)}', '${esc(p.name)}', ${p.version || 1})"
                      title="归档项目">
                <i data-lucide="archive" class="w-2.5 h-2.5 text-slate-400"></i>
                <span>归档</span>
              </button>
            `}

            <!-- 删除到统一回收站 -->
            <button class="hw-btn hw-btn-sm hw-btn-danger flex items-center space-x-0.5 cursor-pointer transition"
                    onclick="event.stopPropagation(); WorkbenchProjects.confirmAction('trash', '${esc(p.id)}', '${esc(p.name)}', ${p.version || 1})"
                    title="删除到统一回收站（非物理直接删除）">
              <i data-lucide="trash-2" class="w-2.5 h-2.5"></i>
              <span>删除</span>
            </button>
          `}
        </div>
      </div>
    </div>
    `;
  }

  // 4. 渲染视图 (默认横排展示前 3 个项目，第三个以后的项目分成三排展示，卡片高度不变)
  function render() {
    const list = getFilteredProjects();

    // 更新总线及胶囊计数
    const countAll = document.getElementById('countAll');
    if (countAll) countAll.textContent = state.projects.length;

    // 渲染卡片流
    const stream = document.getElementById('projectsCardsStream');
    if (stream) {
      if (list.length === 0) {
        // 显式降级：区分「未接入 / 服务不可用 / 请求失败」与「确实没有匹配工程」。
        stream.innerHTML = state.projectsDegradation
          ? degradationNoticeHtml(state.projectsDegradation, '未取到工程列表；本页不会展示任何伪造的示例工程。')
          : `
          <div class="champagne-card p-8 text-center text-slate-500 font-mono gw-type-body-sm w-full">
            <i data-lucide="inbox" class="w-8 h-8 mx-auto mb-2 text-slate-600"></i>
            <div>未检索到匹配的制片工程</div>
          </div>
        `;
      } else {
        if (!state.activeProjectId && list[0]) {
          state.activeProjectId = list[0].id;
        }

        // 核心规则：前 3 个项目默认横排排布；第 3 个以后的项目分成三排展示 (3列网格流)
        const top3 = list.slice(0, 3);
        const rest = list.slice(3);

        let cardsHtml = `
          <!-- 第一排：前 3 个横排工程 -->
          <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 w-full">
            ${top3.map(p => renderCardHtml(p)).join('')}
          </div>
        `;

        // 第 3 个以后的项目：分成三排展示 (采用 3 列网格，每排 3 个)
        if (rest.length > 0) {
          cardsHtml += `
            <div class="flex items-center space-x-2 my-3 w-full">
              <div class="h-px bg-white/10 flex-1"></div>
              <span class="gw-type-body-sm font-mono text-[#eddab3]/80r flex items-center space-x-1.5 px-2 py-0.5 rounded bg-black/40 border border-white/5">
                <i data-lucide="layers" class="w-3 h-3 text-[#dfc384]"></i>
                <span>储备与推进中工程 (${rest.length})</span>
              </span>
              <div class="h-px bg-white/10 flex-1"></div>
            </div>
            <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 w-full">
              ${rest.map(p => renderCardHtml(p)).join('')}
            </div>
          `;
        }

        stream.innerHTML = cardsHtml;
        window.GWProjectArtifactLinks?.hydrate(stream);
      }
    }

    // 渲染表格视图
    const tbody = document.getElementById('projectTableBody');
    if (tbody) {
      tbody.innerHTML = list.map(p => {
        const isDeleted = Boolean(p.deleted_at || state.filterScope === 'trash');
        const isArchived = Boolean(p.archived_at || state.filterScope === 'archived');
        const typeMeta = getProjectTypeMeta(p.project_type);
        const stageName = isDeleted ? '已在回收站' : (isArchived ? '已归档只读' : ({
          planning: '1. 概念立项',
          storyboard: '2. 故事板',
          production: '3. 生成制片',
          review: '4. 审核定剪'
        }[getProjectStage(p)] || '1. 概念立项'));

        return `
          <tr class="hover:bg-white/5 transition cursor-pointer ${isDeleted ? 'opacity-80' : ''}" onclick="WorkbenchProjects.selectProject('${esc(p.id)}')">
            <td class="py-2.5 font-bold text-slate-100 flex items-center space-x-2">
              <i data-lucide="${typeMeta.iconName}" class="w-4 h-4 ${typeMeta.colorClass} shrink-0"></i>
              <span>${esc(p.name)}</span>
            </td>
            <td class="py-2.5 text-[#eddab3]">${typeMeta.label}</td>
            <td class="py-2.5 ${isDeleted ? 'text-red-400' : (isArchived ? 'text-amber-400' : 'text-cyan-300')}">${stageName}</td>
            <td class="py-2.5">
              <div class="flex items-center space-x-2">
                <div class="hw-fader-track-horizontal w-16 h-1">
                  <div class="hw-fader-glow-bar" style="width: ${progressMeta(p).value === null ? 0 : progressMeta(p).value}%;"></div>
                </div>
                ${progressMeta(p).html}
              </div>
            </td>
            <td class="py-2.5 text-slate-400">${rawNumber(p.scenes) === null ? '—' : rawNumber(p.scenes)} / ${rawNumber(p.shots) === null ? '—' : rawNumber(p.shots)}</td>
            <td class="py-2.5 text-slate-400">${formatTime(p.updated_at)}</td>
            <td class="py-2.5 text-right">
              <div class="inline-flex items-center space-x-1.5">
                ${!isDeleted ? `
                  <button onclick="event.stopPropagation(); WorkbenchProjects.openProject('${encodeURIComponent(p.id)}', 'workshop')" class="hw-btn hw-btn-sm hw-btn-gold" title="进入影视工坊">工坊</button>
                  <button onclick="event.stopPropagation(); WorkbenchProjects.openProject('${encodeURIComponent(p.id)}', 'production')" class="hw-btn hw-btn-sm" title="进入制片监视">制片</button>
                  <button onclick="event.stopPropagation(); WorkbenchProjects.openEditProject('${esc(p.id)}')" class="hw-btn hw-btn-sm" title="编辑工程">编辑</button>
                ` : ''}

                ${isDeleted ? `
                  <button onclick="event.stopPropagation(); WorkbenchProjects.confirmAction('restore', '${esc(p.id)}', '${esc(p.name)}', ${p.version || 1})" class="hw-btn hw-btn-sm hw-btn-gold" title="从回收站恢复">恢复</button>
                ` : `
                  ${isArchived ? `
                    <button onclick="event.stopPropagation(); WorkbenchProjects.confirmAction('unarchive', '${esc(p.id)}', '${esc(p.name)}', ${p.version || 1})" class="hw-btn hw-btn-sm" title="取消归档">恢复</button>
                  ` : `
                    <button onclick="event.stopPropagation(); WorkbenchProjects.confirmAction('archive', '${esc(p.id)}', '${esc(p.name)}', ${p.version || 1})" class="hw-btn hw-btn-sm" title="归档项目">归档</button>
                  `}
                  <button onclick="event.stopPropagation(); WorkbenchProjects.confirmAction('trash', '${esc(p.id)}', '${esc(p.name)}', ${p.version || 1})" class="hw-btn hw-btn-sm hw-btn-danger" title="删除到统一回收站（非物理直接删除）">删除</button>
                `}
              </div>
            </td>
          </tr>
        `;
      }).join('');
    }

    // 卡片流由本函数重建 innerHTML：真实读数必须在其之后写入，
    // 否则「资产规模」格会停留在静态初值「未接入」（假降级）。
    syncAssetScale();

    window.lucide?.createIcons();
    updateNavPillsProject();
  }

  // 4.1 单击选中工程
  function selectProject(id) {
    if (!id) return;
    state.activeProjectId = id;
    const found = state.projects.find(p => p.id === id);
    try {
      localStorage.setItem('workspace_project_id', id);
      if (found && found.name) {
        localStorage.setItem('workspace_project_name', found.name);
      }
    } catch (_) {}

    // 更新各卡片高亮选中状态
    document.querySelectorAll('#projectsContainer [data-project-id], #projectTableBody [data-project-id]').forEach(el => {
      if (el.getAttribute('data-project-id') === id) {
        el.classList.add('border-[#dfc384]', 'ring-1', 'ring-[#dfc384]/40');
      } else {
        el.classList.remove('border-[#dfc384]', 'ring-1', 'ring-[#dfc384]/40');
      }
    });

    // 动态同步顶栏各导航按钮的 project_id
    updateNavPillsProject(id);
  }

  // 同步更新顶栏胶囊导航的 project_id
  // 只有真正消费项目上下文的页面才携带参数；项目中心/控制台/设置不带（见 BEHAVIOR-SPEC 4.5）。
  const PROJECT_CONTEXT_PAGES = new Set([
    'workshop.html', 'production.html', 'storyboard.html', 'canvas.html',
    'agents.html', 'workflow.html', 'collab.html'
  ]);

  function updateNavPillsProject(targetId) {
    const pId = targetId || state.activeProjectId || (state.projects[0] && state.projects[0].id) || localStorage.getItem('workspace_project_id');
    if (!pId) return;
    document.querySelectorAll('#navPillsGroup a').forEach(a => {
      const href = a.getAttribute('href');
      if (href && !href.startsWith('http') && !href.startsWith('#')) {
        const url = new URL(href, window.location.origin);
        const page = url.pathname.split('/').pop();
        if (PROJECT_CONTEXT_PAGES.has(page)) {
          url.searchParams.set('project_id', pId);
        } else {
          url.searchParams.delete('project_id');
        }
        a.setAttribute('href', page + url.search);
      }
    });
  }

  // 5. 统一打开/进入项目 (直通生产路由或分镜排期)
  function openProject(id, target = 'production') {
    const targetId = id || state.activeProjectId || (state.projects[0] && state.projects[0].id) || 'proj-01';
    const foundProj = state.projects.find(p => p.id === targetId);
    try {
      localStorage.setItem('workspace_project_id', targetId);
      if (foundProj && foundProj.name) {
        localStorage.setItem('workspace_project_name', foundProj.name);
      }
    } catch (e) {
      console.warn('保存项目上下文失败:', e);
    }

    if (target === 'storyboard') {
      window.location.href = `/static/pages/storyboard.html?project_id=${encodeURIComponent(targetId)}`;
    } else {
      window.location.href = `/static/pages/production.html?project_id=${encodeURIComponent(targetId)}`;
    }
  }

  const VIEW_MODE_KEY = 'workbench_projects_view_mode';
  const LEGACY_VIEW_MODE_KEY = 'v2_projects_view_mode';
  function readViewMode() {
    try {
      const current = localStorage.getItem(VIEW_MODE_KEY);
      if (current === 'grid' || current === 'table') return current;
      const legacy = localStorage.getItem(LEGACY_VIEW_MODE_KEY);
      if (legacy === 'grid' || legacy === 'table') {
        localStorage.setItem(VIEW_MODE_KEY, legacy);
        return legacy;
      }
    } catch (_) {}
    return null;
  }

  // 6. 视图切换 (网格 vs 列表)
  function switchView(view) {
    if (view !== 'grid' && view !== 'table') view = 'grid';
    state.currentView = view;
    try {
      localStorage.setItem(VIEW_MODE_KEY, view);
    } catch (e) {}

    const grid = document.getElementById('projectsGridViewContainer');
    const table = document.getElementById('projectTableView');
    const btnG = document.getElementById('viewBtnGrid');
    const btnT = document.getElementById('viewBtnTable');

    if (btnG) btnG.setAttribute('aria-pressed', String(view === 'grid'));
    if (btnT) btnT.setAttribute('aria-pressed', String(view !== 'grid'));
    if (view === 'grid') {
      if (grid) grid.classList.remove('hidden');
      if (table) table.classList.add('hidden');
      if (btnG) btnG.classList.add('active');
      if (btnT) btnT.classList.remove('active');
    } else {
      if (grid) grid.classList.add('hidden');
      if (table) table.classList.remove('hidden');
      if (btnT) btnT.classList.add('active');
      if (btnG) btnG.classList.remove('active');
    }
  }

  function syncFilters() {
    const sidebar = document.querySelector('[data-project-type]')?.closest('aside');
    sidebar?.querySelectorAll('.tree-node-card').forEach(card => card.classList.remove('active'));
    document.querySelectorAll('#filterCapsulesGroup .filter-pill-btn').forEach(button => {
      const selected = button.dataset.type ? button.dataset.type === state.filterType : button.dataset.scope === state.filterScope && state.filterType === 'all';
      button.classList.toggle('engaged', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    document.querySelectorAll('aside [data-project-type], aside [data-project-scope]').forEach(card => {
      const selected = card.dataset.projectType ? card.dataset.projectType === state.filterType : card.dataset.projectScope === state.filterScope;
      card.classList.toggle('active', selected);
      card.setAttribute('aria-pressed', String(selected));
    });
  }

  // 6. 分类筛选
  function filterType(type, btn) {
    state.filterType = type;
    const reload = state.filterScope !== 'active';
    state.filterScope = 'active';
    syncFilters();
    if (reload) load(); else render();
  }

  // 7. 生命周期与作用域筛选 (全部 active / 已归档 archived / 统一回收站 trash)
  function filterScope(scope, btn) {
    state.filterScope = scope;
    state.filterType = 'all';

    syncFilters();

    return load();
  }

  // 8. 拟物化防误触二次确认弹窗唤起（两档清理策略与防重入/取消护栏）

  function search(val) {
    state.searchQuery = (val || '').trim();
    render();
  }

  // 创建门时保存请求键直到服务端确认，网络结果未知时相同payload可安全重试。
    return { getFilteredProjects, renderCardHtml, render, selectProject, updateNavPillsProject, openProject, readViewMode, switchView, syncFilters, filterType, filterScope, search };
  };
})(window);
