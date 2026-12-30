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
  const root = typeof window !== 'undefined' ? window : globalThis;
  const gw = (root.GW = root.GW || {});
  const internal = (gw.internal = gw.internal || {});
  const mods = (internal.episodeModules = internal.episodeModules || {});

  mods.storyboardView = function (ctx) {
    const { STORYBOARD_DIMENSION_LABELS, dateTime, esc } = ctx;
    const formatScreenplayHtml = (...a) => ctx.formatScreenplayHtml(...a);
    const iconSvg = (...a) => ctx.iconSvg(...a);
    const outlineFields = (...a) => ctx.outlineFields(...a);
    const outlineIsReady = (...a) => ctx.outlineIsReady(...a);
    const promptSource = (...a) => ctx.promptSource(...a);
    const state = ctx.state;
    const storyboardActsCard = (...a) => ctx.storyboardActsCard(...a);
    const storyboardModelSelector = (...a) => ctx.storyboardModelSelector(...a);
    const storyboardOutlineCard = (...a) => ctx.storyboardOutlineCard(...a);
    const storyboardShotCard = (...a) => ctx.storyboardShotCard(...a);
    const storyboardSource = (...a) => ctx.storyboardSource(...a);

  function storyboardSubStep1Markup(pipeline, board, fields, source, ready) {
    return `<div class="grid grid-cols-1 xl:grid-cols-12 gap-5 w-full items-start">
      <!-- LEFT BAY: RAW SCREENPLAY TELEMETRY MONITOR (xl:col-span-5) -->
      <section class="xl:col-span-5 bg-gradient-to-b from-[#14161f] to-[#0c0d12] rounded-xl p-4 border storyboard-surface-card shadow-[0_16px_36px_rgba(0,0,0,0.8)] flex flex-col gap-3">
        <div class="flex items-center justify-between pb-2 border-b border-[#1f222e]">
          <div class="flex items-center gap-2">
            <div class="w-2 h-2 rounded-full bg-gold-primary shadow-[0_0_8px_#dfc384]"></div>
            <span class="font-display font-bold gw-type-body-md text-whiter">原始剧本监视器</span>
            <span class="font-mono gw-type-body-sm text-gold-dim">[CANON-TXT-01]</span>
          </div>
          <div class="flex items-center gap-2">
            <button class="hw-btn flex items-center gap-1" type="button" data-goto-step="script" title="返回剧本生成修改源文本">
              ${iconSvg('history_edu', 'w-3 h-3 text-gold-dim')}
              <span>来源脚本</span>
            </button>
          </div>
        </div>

        <div class="w-full bg-[#06070a] border border-[#1a1c26] rounded-lg p-4 shadow-[inset_0_3px_10px_rgba(0,0,0,0.95),inset_0_1px_2px_rgba(0,0,0,0.9)] overflow-y-auto max-h-[640px] flex flex-col gap-3 font-mono gw-type-body-sm leading-relaxed select-text">
          <div class="p-3 bg-gradient-to-b from-[#0f1118] to-[#090b10] border border-[#222634] rounded shadow-inner flex flex-col gap-1.5">
            <div class="flex items-center justify-between text-gold-light font-bold">
              <span class="gw-type-body-md font-display">${esc(pipeline.title ? `# 《${pipeline.title}》` : '# 剧集创作源')}</span>
              <span class="gw-type-body-sm text-[#787d8e] bg-[#050608] px-2 py-0.5 rounded border border-[#191b24]">EP-CANON</span>
            </div>
            <div class="text-[#a4a8b8] gw-type-body-sm"><span class="text-gold-primary font-semibold">&gt; 种子设定：</span>${esc(pipeline.seed || '尚未设定种子')}</div>
          </div>

          <div class="prose-screenplay flex flex-col gap-3">
            ${formatScreenplayHtml(source, pipeline)}
          </div>
        </div>

        <div class="bg-[#07080b] border border-[#181a24] p-2.5 rounded-lg shadow-inner flex items-center justify-between">
          <div class="flex items-center gap-2">
            ${iconSvg('graphic_eq', 'w-4 h-4 text-gold-dim')}
            <span class="font-mono gw-type-body-sm text-[#767b8d]">DENSITY INDEX</span>
          </div>
          <div class="flex items-center gap-2">
            <div class="flex gap-1">
              <div class="w-1.5 h-3 bg-gold-primary rounded-xs"></div>
              <div class="w-1.5 h-3 bg-gold-primary rounded-xs"></div>
              <div class="w-1.5 h-3 bg-gold-primary rounded-xs"></div>
              <div class="w-1.5 h-3 bg-amber-400 rounded-xs"></div>
              <div class="w-1.5 h-3 bg-[#1e222e] rounded-xs"></div>
            </div>
            <span class="font-mono gw-type-body-sm text-gold-light font-bold">+2.4 dB (HIGH-DENSITY)</span>
          </div>
        </div>
      </section>

      <!-- RIGHT BAY: STRUCTURED OUTLINE DECOMPOSITION RACK (xl:col-span-7) -->
      <section class="xl:col-span-7 bg-gradient-to-b from-[#14161f] to-[#0c0d12] rounded-xl p-4 border storyboard-surface-card shadow-[0_16px_36px_rgba(0,0,0,0.8)] flex flex-col gap-3">
        <div class="flex items-center justify-between pb-2 border-b border-[#1f222e]">
          <div class="flex items-center gap-2">
            <div class="w-2 h-2 rounded-full bg-gold-primary shadow-[0_0_8px_#dfc384]"></div>
            <span class="font-display font-bold gw-type-body-md text-whiter">大纲 (可编辑)</span>
            <span class="font-mono gw-type-body-sm text-gold-dim">PARSED STRUCTURE</span>
          </div>
          <div class="flex items-center gap-2">
            <div class="flex items-center gap-1.5 bg-[#08090d] border border-[#232634] px-2 py-0.5 rounded shadow-inner">
              <span class="w-1.5 h-1.5 rounded-full ${ready ? 'bg-emerald-400 shadow-[0_0_6px_#34d399]' : 'bg-amber-400'}"></span>
              <span class="font-mono gw-type-body-sm ${ready ? 'text-emerald-400' : 'text-amber-300'} font-semibold">${ready ? '字段已对齐' : '待生成大纲'}</span>
            </div>
          </div>
        </div>

        <div class="flex flex-col gap-3">
          ${storyboardOutlineCard('核心冲突', 'coreConflict', '01', fields.coreConflict, '根据剧本提炼核心冲突与危机...', 'CORE_CONFLICT')}
          ${storyboardOutlineCard('主角动机', 'protagonistMotivation', '02', fields.protagonistMotivation, '主角内在与外在驱动力...', 'PROTAGONIST_DRIVE')}
          ${storyboardOutlineCard('信息增量', 'informationGain', '03', fields.informationGain, '本集递进揭露的关键世界观与反转...', 'LORE_DISCLOSURE')}
          ${storyboardActsCard(fields.fiveActs)}
          ${storyboardOutlineCard('场景质量方向', 'sceneQuality', '05', fields.sceneQuality, '光影风格、运镜速度与可拍性指导...', 'SCENE_QUALITY')}
        </div>

        <div class="w-full bg-[#07080b] border border-[#1a1c26] p-2.5 rounded-lg shadow-inner flex flex-col sm:flex-row items-center justify-between gap-3 mt-2">
          <div class="flex items-center gap-2 font-mono gw-type-body-sm text-[#8e93a4]">
            <span class="material-symbols-outlined gw-type-body-md text-gold-dim">tune</span>
            <span>大纲状态：${ready ? '<b class="text-emerald-400">校验通过，可进入拆分</b>' : '<b class="text-amber-400">待校验生成</b>'}</span>
          </div>
          <div class="flex items-center gap-2">
            <button class="hw-btn hw-btn-gold flex items-center gap-1.5 cursor-pointer" type="button" data-outline-generate>
              ${iconSvg('auto_awesome', 'w-4 h-4 text-[#120f05]')}
              <span>${ready ? '重新生成大纲' : '生成结构化大纲'}</span>
            </button>
            ${ready ? `<button class="hw-btn flex items-center gap-1 cursor-pointer" type="button" data-storyboard-substep="2">
              <span>前往步骤 2 拆分分镜</span>
              ${iconSvg('chevron_right', 'w-3.5 h-3.5 text-gold-primary')}
            </button>` : ''}
          </div>
        </div>
      </section>
    </div>`;
  }

  function storyboardSubStep2Markup(pipeline, board, ready) {
    const shots = board.shots || [];
    const totalDuration = shots.reduce((sum, s) => sum + Number(s.duration || 8), 0);
    return `<section class="w-full bg-gradient-to-b from-[#14161f] to-[#0c0d12] rounded-xl p-5 border storyboard-surface-card shadow-[0_16px_36px_rgba(0,0,0,0.8)] flex flex-col gap-4">
      <!-- 顶栏信息与统计条 -->
      <div class="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-[#1f222e]">
        <div class="flex items-center gap-3">
          <div class="w-2.5 h-7 rounded-full bg-gradient-to-b from-gold-light to-gold-dim shadow-[0_0_10px_rgba(223,195,132,0.5)]"></div>
          <div class="flex flex-col">
            <div class="flex items-center gap-2">
              <h3 class="font-display gw-type-body-lg font-bold text-white">步骤 2 / 具体镜头节拍拆解</h3>
              <span class="font-mono gw-type-body-sm px-2 py-0.5 bg-gold-primary/20 text-gold-light border border-gold-primary/40 rounded font-bold">${shots.length} 镜已拆分</span>
            </div>
            <span class="font-mono gw-type-body-sm text-[#787d8e]">根据步骤1大纲，拆分具体机位、景别、运动、转场与关键节拍</span>
          </div>
        </div>

        <div class="flex items-center gap-3 flex-wrap">
          <div class="flex items-center gap-2 bg-[#090a0e] px-3 py-1.5 rounded-lg border border-[#1f222e] font-mono gw-type-body-sm">
            <span class="text-[#6d7283]">预估总片长:</span>
            <span class="text-gold-light font-bold">${totalDuration} 秒</span>
          </div>
          <button class="hw-btn hw-btn-gold flex items-center gap-1.5 cursor-pointer" type="button" data-shots-generate ${ready ? '' : 'disabled'}>
            ${iconSvg('movie_edit', 'w-3.5 h-3.5 text-[#120f05]')}
            <span>${shots.length ? '重新拆分分镜' : '确认大纲并拆分分镜'}</span>
          </button>
          ${shots.length ? `<button class="hw-btn flex items-center gap-1 cursor-pointer" type="button" data-storyboard-substep="3">
            <span>前往步骤 3 提交审核</span>
            ${iconSvg('chevron_right', 'w-3.5 h-3.5 text-gold-primary')}
          </button>` : ''}
        </div>
      </div>

      <!-- 镜头网格 / 空态机架 -->
      ${shots.length ? `<div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        ${shots.map(storyboardShotCard).join('')}
      </div>` : `<div class="w-full py-16 px-6 bg-[#08090d] rounded-xl border border-dashed border-[#242836] flex flex-col items-center justify-center text-center gap-3 shadow-inner">
        ${iconSvg('view_timeline', 'w-12 h-12 text-gold-dim/40')}
        <div class="flex flex-col gap-1 max-w-md">
          <h4 class="font-display gw-type-body-md font-bold text-[#e1e4ed]">尚未生成分镜镜头组</h4>
          <p class="font-mono gw-type-body-sm text-[#6e7384]">请先在步骤 1 确认结构化大纲，然后点击上方“确认大纲并拆分分镜”，分镜师 Agent 将自动为您规划逐镜头参数。</p>
        </div>
        <button class="hw-btn hw-btn-gold mt-2 cursor-pointer" type="button" data-shots-generate ${ready ? '' : 'disabled'}>
          一键拆分具体分镜
        </button>
      </div>`}
    </section>`;
  }

  function storyboardSubStep3Markup(pipeline, board) {
    const review = board.review;
    const shots = board.shots || [];
    if (!review) {
      return `<section class="w-full bg-gradient-to-b from-[#14161f] to-[#0c0d12] rounded-xl p-6 border storyboard-surface-card shadow-[0_16px_36px_rgba(0,0,0,0.8)] flex flex-col items-center justify-center text-center gap-4 py-16">
        <div class="relative w-14 h-14 rounded-full bg-gradient-to-br from-[#1e2230] to-[#0d0f15] border border-gold-primary/30 flex items-center justify-center shadow-lg">
          ${iconSvg('rate_review', 'w-7 h-7 text-gold-primary')}
          <span class="absolute -top-0.5 -right-0.5 w-3 h-3 rounded-full bg-amber-400 shadow-[0_0_8px_#f59e0b] animate-ping"></span>
        </div>
        <div class="flex flex-col gap-1.5 max-w-lg">
          <h3 class="font-display gw-type-headline-sm font-medium text-white">步骤 3 / 分镜审片官审核与重拆</h3>
          <p class="font-mono gw-type-body-sm text-[#7e8498] leading-relaxed">Gods' Workbench 严格分镜审片官将对叙事清晰度、镜头连续性、可执行性、节奏控制力、资产一致性进行 0-100 分综合打分（80 分及格），并提供逐条针对性修改意见。</p>
        </div>
        <div class="flex items-center gap-3 mt-2">
          <button class="hw-btn hw-btn-gold flex items-center gap-2 cursor-pointer" type="button" data-storyboard-review ${shots.length ? '' : 'disabled'}>
            ${iconSvg('auto_awesome', 'w-4 h-4 text-[#120f05]')}
            <span>提交严格分镜审片官审核</span>
          </button>
          <button class="hw-btn cursor-pointer" type="button" data-storyboard-substep="2">
            返回调整镜头
          </button>
        </div>
      </section>`;
    }

    const isPassed = review.status === 'passed';
    const dimensions = Array.isArray(review.dimensions) ? review.dimensions : [];
    const problems = Array.isArray(review.problems) && review.problems.length ? review.problems : review.issues || ['未检出明显问题。'];
    const suggestions = Array.isArray(review.suggestions) && review.suggestions.length ? review.suggestions : ['按既定分镜推进。'];
    const priorities = Array.isArray(review.priority) && review.priority.length ? review.priority : ['先落实关键连贯性修改。'];
    const summary = String(review.summary || review.overallVerdict || '分镜审核已返回');

    return `<section class="w-full bg-gradient-to-b from-[#14161f] to-[#0c0d12] rounded-xl p-5 border storyboard-surface-card shadow-[0_16px_36px_rgba(0,0,0,0.8)] flex flex-col gap-4">
      <!-- 审核总览头卡 -->
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-4 items-center bg-[#07090e] p-4 rounded-xl border border-[#1e2230] shadow-inner">
        <!-- 综合得分 -->
        <div class="lg:col-span-3 flex flex-col items-center justify-center p-3 bg-[#0a0d14] rounded-lg border border-[#222738]">
          <span class="font-mono gw-type-body-sm text-[#6d7283]r">综合审片得分</span>
          <div class="flex items-baseline gap-1 my-1">
            <span class="font-mono gw-type-headline-lg font-black ${isPassed ? 'text-emerald-400' : 'text-amber-400'}">${esc(review.score)}</span>
            <span class="font-mono gw-type-body-sm text-[#555a6a]">/ 100</span>
          </div>
          <span class="decision-stamp ${isPassed ? 'passed' : 'failed'}">${isPassed ? '审核通过 PASSED' : '待修改 REVISE'}</span>
          <span class="font-mono gw-type-body-sm text-[#555a6a] mt-2">${esc(dateTime(review.at))}</span>
        </div>

        <!-- 审片官总评 -->
        <div class="lg:col-span-9 flex flex-col justify-center gap-2">
          <div class="flex items-center justify-between border-b border-[#181a24] pb-1.5">
            <div class="flex items-center gap-2">
              <span class="w-2 h-2 rounded-full ${isPassed ? 'bg-emerald-400' : 'bg-amber-400'}"></span>
              <span class="font-display gw-type-body-md font-bold text-gold-light">严格分镜审片官结论</span>
            </div>
            <span class="font-mono gw-type-body-sm text-[#6d7283]">REVIEW AGENT: MK-IV</span>
          </div>
          <p class="gw-type-body-sm text-[#cfd3e2] leading-relaxed select-text">${esc(summary)}</p>
        </div>
      </div>

      <!-- 五维专业评分雷达网格 -->
      <div class="flex flex-col gap-2">
        <span class="font-mono gw-type-body-sm text-gold-dim font-bold">五维专业量化指标</span>
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          ${dimensions.map(item => {
            const key = String(item.key || item.name || '');
            const label = STORYBOARD_DIMENSION_LABELS[key] || key;
            const score = Number(item.score || 0);
            return `<div class="bg-[#090b10] p-3 rounded-lg border border-[#1e2230] shadow-inner flex flex-col justify-between gap-2">
              <div>
                <div class="flex items-center justify-between font-mono gw-type-body-sm pb-1 border-b border-[#151722]">
                  <strong class="text-white">${esc(label)}</strong>
                  <span class="${score >= 80 ? 'text-emerald-400' : 'text-amber-400'} font-bold">${score}</span>
                </div>
                <div class="w-full h-1 bg-[#12141c] rounded-full overflow-hidden my-2">
                  <div class="h-full ${score >= 80 ? 'bg-emerald-400' : 'bg-amber-400'} rounded-full" style="width:${Math.max(0, Math.min(100, score))}%"></div>
                </div>
              </div>
              <p class="gw-type-body-sm text-[#8e93a4] leading-relaxed line-clamp-3" title="${esc(item.comment)}">${esc(item.comment || '检查完成')}</p>
            </div>`;
          }).join('')}
        </div>
      </div>

      <!-- 问题清单与修改意见 (双舱) -->
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <!-- 主要问题与优先级 -->
        <div class="bg-[#090b10] p-4 rounded-xl border border-[#1e2230] flex flex-col gap-2 shadow-inner">
          <div class="flex items-center justify-between pb-1.5 border-b border-[#181a24]">
            <span class="font-display gw-type-body-sm font-bold text-amber-300 flex items-center gap-1.5">
              ${iconSvg('warning', 'w-3.5 h-3.5 text-amber-400')}
              <span>检出主要问题与高危项</span>
            </span>
            <span class="font-mono gw-type-body-sm text-[#6d7283]">${problems.length} 项</span>
          </div>
          <ul class="space-y-1.5 font-mono gw-type-body-sm text-[#cfd3e2]">
            ${problems.map(p => `<li class="flex items-start gap-1.5"><span class="text-amber-400 mt-0.5">•</span><span>${esc(p)}</span></li>`).join('')}
          </ul>
        </div>

        <!-- 针对性可执行建议 -->
        <div class="bg-[#090b10] p-4 rounded-xl border border-[#1e2230] flex flex-col gap-2 shadow-inner">
          <div class="flex items-center justify-between pb-1.5 border-b border-[#181a24]">
            <span class="font-display gw-type-body-sm font-bold text-emerald-300 flex items-center gap-1.5">
              ${iconSvg('auto_fix_high', 'w-3.5 h-3.5 text-emerald-400')}
              <span>修改建议与优化路径</span>
            </span>
            <span class="font-mono gw-type-body-sm text-[#6d7283]">${suggestions.length} 条</span>
          </div>
          <ul class="space-y-1.5 font-mono gw-type-body-sm text-[#cfd3e2]">
            ${suggestions.map(s => `<li class="flex items-start gap-1.5"><span class="text-emerald-400 mt-0.5">✓</span><span>${esc(s)}</span></li>`).join('')}
          </ul>
        </div>
      </div>

      <!-- 审片操作按键栏 -->
      <div class="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2 border-t border-[#181a24]">
        <div class="flex items-center gap-2">
          <button class="hw-btn flex items-center gap-1.5 cursor-pointer" type="button" data-storyboard-review>
            ${iconSvg('refresh', 'w-3.5 h-3.5 text-gold-primary')}
            <span>重新提交审核</span>
          </button>
          <button class="hw-btn cursor-pointer" type="button" data-storyboard-substep="2">
            返回调整镜头
          </button>
        </div>

        <div class="flex items-center gap-3">
          ${!isPassed ? `<button class="hw-btn hw-btn-gold flex items-center gap-1.5 cursor-pointer" type="button" data-revise-storyboard>
            ${iconSvg('auto_fix_high', 'w-4 h-4 text-current')}
            <span>按审核意见一键重拆分镜</span>
          </button>` : ''}
          <button class="hw-btn flex items-center gap-1.5 cursor-pointer" type="button" data-complete-storyboard>
            <span>确认分镜，进入视频脚本</span>
            ${iconSvg('arrow_forward', 'w-4 h-4 text-white')}
          </button>
        </div>
      </div>
    </section>`;
  }

  function storyboardMarkup(pipeline, stage, data) {
    const board = data.storyboard;
    const fields = outlineFields(board.outline);
    const source = storyboardSource(pipeline, data);
    const ready = outlineIsReady(board.outline);
    const shots = board.shots || [];
    const review = board.review || null;

    // 当前选中的子步骤：1 大纲规划，2 镜头节拍拆解，3 审片与重拆
    const subStep = state.storyboardSubStep === 1 || state.storyboardSubStep === 2 || state.storyboardSubStep === 3
      ? state.storyboardSubStep
      : review ? 3 : shots.length > 0 ? 2 : 1;

    return `<section class="w-full flex flex-col justify-between bg-chassis-bg min-h-screen text-[#e3e2e6] select-none" id="stage-storyboard">
      <main class="w-full max-w-[1680px] mx-auto p-4 flex flex-col gap-4">
        <!-- ===================================================================== -->
        <!-- TOP CONSOLE RACK: TELEMETRY & MODEL SELECTOR BAY                      -->
        <!-- ===================================================================== -->
        <header class="w-full bg-gradient-to-b from-[#171920] to-[#0f1115] rounded-xl p-4 border storyboard-surface-card shadow-[0_12px_28px_rgba(0,0,0,0.75)] relative overflow-hidden">
          <div class="absolute inset-0 gold-radial-flare pointer-events-none"></div>

          <!-- Upper Row: Telemetry, Model Bay & Global Steps -->
          <div class="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-3 border-b border-[#1f222d]">
            <!-- Left: Telemetry Block -->
            <div class="flex items-center gap-3">
              <div class="w-2.5 h-8 rounded-full bg-gradient-to-b from-gold-light to-gold-dim shadow-[0_0_12px_rgba(223,195,132,0.6)]"></div>
              <div class="flex flex-col">
                <div class="flex items-center gap-2 flex-wrap">
                  <span class="font-display gw-type-body-md text-gold-light font-bold">步骤 03 / 分镜脚本</span>
                  <span class="text-gold-dim">·</span>
                  <span class="font-mono gw-type-body-sm text-[#8e93a4]">SHOT-PLANNING ENGINE v4.2 PRO</span>
                  <span class="font-mono gw-type-body-sm px-1.5 py-0.5 bg-gold-primary/20 text-gold-light border border-gold-primary/30 rounded">${ready ? 'PARSED' : 'STANDBY'}</span>
                </div>
                <div class="flex items-center gap-2 mt-0.5 gw-type-body-sm text-[#9a9da8]">
                  <span>提示词链路锁定：</span>
                  <span class="font-mono text-gold-light bg-[#0a0c10] px-2 py-0.5 rounded border border-[#21242e] flex items-center gap-1.5">
                    ${iconSvg('lock', 'w-3 h-3 text-gold-primary')}
                    ${esc(promptSource(pipeline, stage))}
                  </span>
                </div>
              </div>
            </div>

            <!-- Center/Right: Model Selector & Global Step Jumper -->
            <div class="flex items-center flex-wrap gap-3">
              ${storyboardModelSelector(pipeline, stage)}

              <!-- 全局步骤快速切换胶囊 -->
              <div class="flex items-center gap-1 p-1 bg-[#090b10] border border-[#222634] rounded-lg shadow-inner">
                <button class="hw-btn cursor-pointer" type="button" data-goto-step="script">01 剧本</button>
                <button class="hw-btn cursor-pointer" type="button" data-goto-step="assets">02 资产</button>
                <button class="hw-btn hw-btn-gold relative cursor-pointer" type="button" data-goto-step="video">
                  03 分镜
                </button>
                <button class="hw-btn cursor-pointer" type="button" data-goto-step="audio_compose">04 视频</button>
              </div>
            </div>
          </div>

          <!-- Lower Row: Sub-rail Segmented Capsule Deck & Metric Bar -->
          <div class="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-3 pt-3">
            <!-- Step Sub-rail Capsules (可点击切换 1 / 2 / 3) -->
            <div class="btn-segmented-deck flex items-center flex-wrap">
              <!-- Step 1 Capsule -->
              <button class="btn-segmented-item ${subStep === 1 ? 'active' : ''}" type="button" aria-pressed="${subStep === 1}" data-storyboard-substep="1">
                ${iconSvg('check_circle', `w-3.5 h-3.5 ${ready ? 'text-gold-primary' : 'text-[#616677]'}`)}
                <span class="font-mono gw-type-body-md font-bold">步骤 1 大纲规划</span>
                ${ready ? '<span class="font-mono gw-type-body-sm bg-gold-primary text-black font-extrabold px-1.5 py-0.5 rounded">DONE</span>' : ''}
              </button>

              <!-- Step 2 Capsule -->
              <button class="btn-segmented-item ${subStep === 2 ? 'active' : ''}" type="button" aria-pressed="${subStep === 2}" data-storyboard-substep="2">
                ${iconSvg('movie_edit', 'w-3.5 h-3.5 text-current')}
                <span class="font-mono gw-type-body-smr">步骤 2 分镜节拍拆解</span>
                ${shots.length ? `<span class="font-mono gw-type-body-sm bg-[#1e2230] text-gold-light px-1.5 py-0.5 rounded font-bold">${shots.length} 镜</span>` : ''}
              </button>

              <!-- Step 3 Capsule -->
              <button class="btn-segmented-item ${subStep === 3 ? 'active' : ''}" type="button" aria-pressed="${subStep === 3}" data-storyboard-substep="3">
                ${iconSvg('rate_review', 'w-3.5 h-3.5 text-current')}
                <span class="font-mono gw-type-body-smr">步骤 3 镜头机位与审片</span>
                ${review ? `<span class="font-mono gw-type-body-sm ${review.status === 'passed' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-amber-500/20 text-amber-300'} px-1.5 py-0.5 rounded font-bold">${review.score}分</span>` : ''}
              </button>
            </div>

            <!-- Token Budget / Telemetry Gauge -->
            <div class="flex items-center gap-2.5 bg-[#08090d] border border-[#1d202b] px-3 py-1 rounded">
              <span class="font-mono gw-type-body-sm text-[#717688]">TOKEN BUDGET</span>
              <div class="w-20 h-1.5 bg-[#12141c] rounded-full overflow-hidden p-0.5">
                <div class="h-full w-1/4 bg-gold-primary rounded-full shadow-[0_0_6px_#dfc384]"></div>
              </div>
              <span class="font-mono gw-type-body-sm text-gold-light font-bold">12,480 / 128K</span>
            </div>
          </div>
        </header>

        <!-- ===================================================================== -->
        <!-- MAIN WORKBENCH VIEWPORT (根据子步骤渲染)                               -->
        <!-- ===================================================================== -->
        ${subStep === 1
          ? storyboardSubStep1Markup(pipeline, board, fields, source, ready)
          : subStep === 2
          ? storyboardSubStep2Markup(pipeline, board, ready)
          : storyboardSubStep3Markup(pipeline, board)}
      </main>

      <!-- ===================================================================== -->
      <!-- FOOTER DOCK (完整双向路由动作坞)                                      -->
      <!-- ===================================================================== -->
      <footer class="w-full bg-[#07080c] border-t border-[#1a1c26] px-6 py-3 shadow-[0_-8px_24px_rgba(0,0,0,0.85)] flex flex-col md:flex-row items-center justify-between gap-4 mt-6">
        <!-- 遥测与状态 -->
        <div class="flex items-center gap-3 font-mono gw-type-body-sm text-[#717688]">
          <div class="flex items-center gap-1.5 bg-[#0b0d13] px-2.5 py-1 rounded border border-[#1b1e2a]">
            <span class="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_6px_#34d399]"></span>
            <span>SHOT METRIC BUS: SYNC OK</span>
          </div>
          <span class="hidden sm:inline text-[#3a3f50]">|</span>
          <span class="hidden sm:inline">ACTS: 05 / 05</span>
          <span class="hidden sm:inline">BEATS: ${shots.length || 0} PTS</span>
        </div>

        <!-- 动作操作区 -->
        <div class="flex items-center gap-3 w-full md:w-auto justify-end">
          <!-- 上一步：资产生成 -->
          <button class="hw-btn flex items-center gap-1.5 cursor-pointer" type="button" data-goto-step="assets" title="返回资产生成">
            ${iconSvg('arrow_back', 'w-3.5 h-3.5 text-[#8b909f]')}
            <span>上一步：资产生成</span>
          </button>

          <!-- 中间主行动键 (按当前子步骤动态展现) -->
          ${subStep === 1 ? `<button class="hw-btn hw-btn-gold flex items-center gap-1.5 cursor-pointer" type="button" data-outline-generate>
            ${iconSvg('auto_awesome', 'w-4 h-4 text-[#1a1308]')}
            <span>${ready ? '更新大纲规划' : '生成大纲规划'}</span>
          </button>` : subStep === 2 ? `<button class="hw-btn hw-btn-gold flex items-center gap-1.5 cursor-pointer" type="button" data-shots-generate ${ready ? '' : 'disabled'}>
            ${iconSvg('movie_edit', 'w-4 h-4 text-[#1a1308]')}
            <span>${shots.length ? '重新拆分分镜' : '拆分具体分镜'}</span>
          </button>` : review && review.status !== 'passed' ? `<button class="hw-btn hw-btn-gold flex items-center gap-1.5 cursor-pointer" type="button" data-revise-storyboard>
            ${iconSvg('auto_fix_high', 'w-4 h-4 text-[#1a1308]')}
            <span>按意见一键重拆分镜</span>
          </button>` : `<button class="hw-btn hw-btn-gold flex items-center gap-1.5 cursor-pointer" type="button" data-storyboard-review ${shots.length ? '' : 'disabled'}>
            ${iconSvg('auto_awesome', 'w-4 h-4 text-[#1a1308]')}
            <span>提交分镜审核</span>
          </button>`}

          <!-- 下一步：视频脚本 -->
          <button class="hw-btn flex items-center gap-1.5 cursor-pointer group" type="button" data-goto-step="audio_compose" title="前往视频脚本制作">
            <span>下一步：视频脚本</span>
            ${iconSvg('arrow_forward', 'w-3.5 h-3.5 text-primary group-hover:translate-x-0.5 transition-transform')}
          </button>
        </div>
      </footer>

      <!-- 底板信息条 -->
      <div class="w-full bg-[#060709] border-t border-[#14161f] py-2 px-6 flex items-center justify-between gw-type-body-sm font-mono text-[#575246]">
        <div class="flex items-center gap-3">
          <span class="text-[#7c7567]">GODS' WORKBENCH ARCHITECTURE</span>
          <span>SYS-REV 4.8.2-NEO</span>
        </div>
        <div class="flex items-center gap-4">
          <span>CLOCK: ATOMIC LOCK 10MHz</span>
          <span>© 2026 ALL RIGHTS RESERVED</span>
        </div>
      </div>
    </section>`;
  }


    return {
      storyboardMarkup,
      storyboardSubStep1Markup,
      storyboardSubStep2Markup,
      storyboardSubStep3Markup
    };
  };
})();
