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

  mods.scriptView = function (ctx) {
    const { SCRIPT_DIMENSION_LABELS, SCRIPT_DURATIONS, SCRIPT_GENRES, SCRIPT_MODES, SCRIPT_PACINGS, SCRIPT_STYLES, STAGES, dateTime, esc } = ctx;
    const buildScriptHeaderMeta = (...a) => ctx.buildScriptHeaderMeta(...a);
    const checksum = (...a) => ctx.checksum(...a);
    const iconSvg = (...a) => ctx.iconSvg(...a);
    const modelOptions = (...a) => ctx.modelOptions(...a);
    const pendingFor = (...a) => ctx.pendingFor(...a);
    const promptDocument = (...a) => ctx.promptDocument(...a);
    const promptSource = (...a) => ctx.promptSource(...a);
    const scriptMode = (...a) => ctx.scriptMode(...a);
    const selectedProviderModel = (...a) => ctx.selectedProviderModel(...a);
    const stageOutput = (...a) => ctx.stageOutput(...a);
    const state = ctx.state;
    const statusClass = (...a) => ctx.statusClass(...a);
    const statusText = (...a) => ctx.statusText(...a);

  function formatScreenplayHtml(text, pipeline) {
    if (!text || !text.trim()) {
      return `<div class="h-full flex flex-col items-center justify-center text-center p-8 text-neutral-500 gap-3 min-h-[260px]">
        ${iconSvg('description', 'w-10 h-10 text-gold-dim/40')}
        <div class="flex flex-col gap-1">
          <span class="font-display gw-type-body-md text-neutral-300 font-medium">暂无剧本正文</span>
          <span class="font-body gw-type-body-sm text-neutral-500">在左侧机架配置参数并点击「生成剧本」，或切换「编辑源码」模式直接撰写</span>
        </div>
      </div>`;
    }

    const lines = text.split('\n');
    let html = '';
    let actionBuffer = [];

    function flushAction() {
      if (actionBuffer.length) {
        html += `<p class="pl-2.5 border-l-2 border-gold-primary/60 text-neutral-200">${actionBuffer.join('<br/>')}</p>`;
        actionBuffer = [];
      }
    }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) {
        flushAction();
        continue;
      }
      if (line.startsWith('# ')) {
        flushAction();
        html += `<div class="flex items-center justify-between pb-2 border-b border-white/5">
          <h2 class="font-display gw-type-body-lg font-bold text-gold-light tracking-tight">${esc(line)}</h2>
          <span class="font-mono gw-type-body-sm text-neutral-500">DRAFT REV 1.4</span>
        </div>`;
      } else if (line.startsWith('> ')) {
        flushAction();
        html += `<div class="p-2 rounded bg-[#0b0d11] border border-white/5 font-mono gw-type-body-sm text-neutral-400 flex flex-col gap-1">
          <p><span class="text-gold-dim">&gt; 提示：</span>${esc(line.slice(2))}</p>
        </div>`;
      } else if (line.startsWith('## ')) {
        flushAction();
        html += `<div class="flex flex-col gap-2 pt-2 border-t border-white/5">
          <h3 class="font-mono gw-type-body-sm font-bold text-gold-primary">${esc(line)}</h3>
        </div>`;
      } else if (line.startsWith('**出场人物：') || line.startsWith('出场人物：')) {
        flushAction();
        html += `<p class="font-mono gw-type-body-sm text-neutral-500">${esc(line)}</p>`;
      } else if (line.startsWith('△') || line.startsWith('▲') || line.startsWith('- ')) {
        actionBuffer.push(esc(line));
      } else {
        flushAction();
        html += `<p class="text-neutral-300">${esc(line)}</p>`;
      }
    }
    flushAction();
    return html || `<p class="text-neutral-300 whitespace-pre-wrap">${esc(text)}</p>`;
  }

  function scriptMarkup(pipeline, stage, data) {
    const output = stageOutput(pipeline, stage);
    const hasGeneratedScript = Boolean(data.history.some(item => ['script-generated', 'script-revised'].includes(item.type)));
    const generatingScript = pendingFor(pipeline, 'scriptGeneration');
    const review = data.history.find(item => item.type === 'script-review') || null;
    const selectedMode = SCRIPT_MODES.find(item => item.key === data.scriptMode) || SCRIPT_MODES[0];
    const modeOptions = SCRIPT_MODES.map(item => `<option class="bg-[#101217] text-neutral-200" value="${esc(item.key)}"${item.key === selectedMode.key ? ' selected' : ''}>${esc(item.label)}</option>`).join('');

    const currentGenre = data.scriptGenre || '成长 / 剧情';
    const currentStyle = data.scriptStyle || '电影感写实';
    const currentDuration = data.scriptDuration || '1分钟 (01:00)';
    const currentPacing = SCRIPT_PACINGS.includes(data.scriptPacing) ? data.scriptPacing : '1.25x';

    const genreIdx = Math.max(0, SCRIPT_GENRES.indexOf(currentGenre));
    const styleIdx = Math.max(0, SCRIPT_STYLES.indexOf(currentStyle));
    const durationIdx = Math.max(0, SCRIPT_DURATIONS.indexOf(currentDuration));
    const pacingIdx = Math.max(0, SCRIPT_PACINGS.indexOf(currentPacing));

    const genreAngle = genreIdx * 60 - 90;
    const styleAngle = styleIdx * 60 - 45;
    const durationAngle = durationIdx * 72;

    const charCount = String(data.scriptDraft ? data.scriptDraft.length : 0).padStart(2, '0');
    const spec = STAGES[0];
    const modelKind = spec.modelKind || 'text';
    const models = modelOptions(modelKind);
    const selectedModel = selectedProviderModel(pipeline, 'script', modelKind);

    const {isRunning, s2Stage, s2Version, syncState, isDone, statusLedColor, syncBannerHtml} = buildScriptHeaderMeta(pipeline, stage, data);



    const hasReview = Boolean(review && typeof review.score === 'number');
    const scoreVal = hasReview ? (Number(review.score) || 0) : '--';
    const isPass = hasReview ? (review.status === 'passed' || Number(review.score) >= 80) : false;
    const dashLength = hasReview ? (Number(review.score) / 100 * 251.3).toFixed(1) : 0;

    const defaultDims = [
      { name: '故事推进', score: '--', comment: '待送审评估' },
      { name: '角色与情感', score: '--', comment: '待送审评估' },
      { name: '对白质量', score: '--', comment: '待送审评估' },
      { name: '节奏控制', score: '--', comment: '待送审评估' },
      { name: '追读力', score: '--', comment: '待送审评估' },
      { name: '去 AI 味', score: '--', comment: '待送审评估' }
    ];

    const dimensions = hasReview && Array.isArray(review.dimensions) && review.dimensions.length ? review.dimensions : defaultDims;
    const problems = hasReview && Array.isArray(review.problems) && review.problems.length ? review.problems.map((p, idx) => {
      const parts = String(p).split('：');
      return {
        title: parts[0] || String(p),
        desc: parts[1] || '待核查处理。',
        red: idx < 2
      };
    }) : [];

    const dimCards = dimensions.map(dim => {
      const key = String(dim.key || dim.name || '');
      const label = SCRIPT_DIMENSION_LABELS[key] || key;
      const numScore = Number(dim.score);
      const isNum = Number.isFinite(numScore);
      const colorClass = isNum ? (numScore >= 80 ? 'text-gold-light' : numScore >= 70 ? 'text-gold-primary' : 'text-brand-red') : 'text-neutral-400';
      const barColor = isNum ? (numScore >= 80 ? 'bg-gold-light shadow-[0_0_6px_#fcdf9d]' : numScore >= 70 ? 'bg-gold-primary shadow-[0_0_6px_#dfc384]' : 'bg-brand-red shadow-[0_0_6px_#ef4444]') : 'bg-neutral-700';
      const barWidth = isNum ? Math.min(100, Math.max(5, numScore)) : 0;
      return `<div class="bay-inset p-3 rounded flex flex-col justify-between gap-1.5">
        <div class="flex items-center justify-between">
          <span class="font-display gw-type-body-sm text-neutral-300 font-medium">${esc(label)}</span>
          <span class="font-mono gw-type-body-md ${colorClass} font-bold">${esc(String(dim.score))}</span>
        </div>
        <div class="w-full h-1.5 bg-[#171a22] rounded-full overflow-hidden">
          <div class="h-full ${barColor}" style="width: ${barWidth}%;"></div>
        </div>
        <p class="font-body gw-type-body-sm text-neutral-400 line-clamp-2 leading-tight">${esc(dim.comment || '维度检验通过。')}</p>
      </div>`;
    }).join('');

    const problemCards = problems.length ? problems.map(prob => {
      return `<div class="flex items-start gap-2 bg-[#0c0d12] p-2 rounded border border-white/5">
        <span class="w-1.5 h-1.5 rounded-full ${prob.red ? 'bg-brand-red shadow-[0_0_6px_#ef4444]' : 'bg-brand-orange shadow-[0_0_6px_#f97316]'} mt-1.5 shrink-0"></span>
        <div class="flex flex-col">
          <span class="font-mono gw-type-body-sm text-neutral-200 font-semibold">${esc(prob.title)}</span>
          <span class="font-body gw-type-body-sm text-neutral-400">${esc(prob.desc)}</span>
        </div>
      </div>`;
    }).join('') : `<div class="col-span-2 p-3 text-center text-neutral-500 font-body gw-type-body-sm bg-[#0c0d12] rounded border border-white/5">暂无待处理问题。剧本生成或编辑后点击右侧「送审 (SUBMIT AUDIT)」，AI 审计员将在此输出问题排查与针对性修改清单。</div>`;

    return `<section class="stage stage-script ${statusClass(stage.status)} w-full flex flex-col gap-5" id="stage-script">
      <!-- Top Hardware Sub-Header Bay -->
      <section class="stitch-deck-top champagne-card rounded-lg">
        <div class="flex flex-col gap-1">
          <div class="flex items-center gap-2.5">
            <span class="w-2 h-2 rounded-full bg-gold-primary shadow-[0_0_8px_#dfc384]"></span>
            <span class="font-mono gw-type-body-smst text-gold-dim font-bold">STAGE PROTOCOL 01</span>
            <span class="text-neutral-600 font-mono">/</span>
            <span class="font-display gw-type-body-md text-gold-light font-semibold">剧本生成 (SCRIPT PLANNING)</span>
          </div>
          <div class="flex items-center gap-2 text-neutral-400 font-body gw-type-body-sm">
            ${iconSvg('hub', 'w-3.5 h-3.5 text-gold-primary')}
            <span>提示词链路：<strong class="text-neutral-200 font-medium">${esc(promptSource(pipeline, stage))}</strong></span>
            <span class="px-1.5 py-0.5 rounded bg-[#090a0d] font-mono gw-type-body-sm text-gold-dim border border-white/5">SYNAPSE OK</span>
          </div>
        </div>
        <!-- Model Selector Chiseled Socket -->
        <div class="bay-inset px-3 py-1.5 rounded flex items-center gap-3">
          <div class="flex flex-col">
            <span class="font-mono gw-type-body-sm text-neutral-500r">NEURAL ENGINE COUPLER</span>
            <div class="flex items-center gap-2">
              ${iconSvg('memory', 'w-4 h-4 text-gold-primary')}
              <select class="bg-transparent text-neutral-200 font-mono gw-type-body-md font-medium focus:outline-none cursor-pointer border-none p-0" data-stage-model="script" aria-label="选择剧本模型" ${models.length ? '' : 'disabled'}>
                ${models.length ? models.map(item => `<option class="bg-[#101217] text-neutral-200" value="${esc(`${item.provider_id}:::${item.model}`)}"${item.provider_id === selectedModel.provider_id && item.model === selectedModel.model ? ' selected' : ''}>${esc(item.provider_name)} / ${esc(item.label)}</option>`).join('') : '<option class="bg-[#101217]">未配置模型</option>'}
              </select>
            </div>
          </div>
          <div class="h-6 w-px bg-white/10"></div>
          <div class="flex items-center gap-1.5 bg-[#141720] px-2.5 py-1 rounded border border-gold-primary/30 shadow-[0_0_8px_rgba(223,195,132,0.15)]">
            <span class="w-1.5 h-1.5 rounded-full ${statusLedColor}"></span>
            <span class="font-mono gw-type-body-sm text-gold-light font-bold">${esc(statusText(s2Stage?.status || stage.status))}</span>
          </div>
        </div>
      </section>

      <!-- Main Dual-Bay Workstation Grid -->
      <div class="stitch-workstation-grid">
        <!-- Left Hardware Console: Input & Tactile Knobs (5 Cols) -->
        <section class="stitch-console-left champagne-card rounded-lg">
          <!-- Section Tag -->
          <div class="flex items-center justify-between pb-2 border-b border-white/5">
            <div class="flex items-center gap-2">
              ${iconSvg('tune', 'w-4 h-4 text-gold-primary')}
              <span class="font-display gw-type-body-md text-neutral-200 font-bold">剧本生成参数机架</span>
            </div>
            <span class="font-mono gw-type-body-sm text-gold-dimst">SLOT A-01</span>
          </div>

          <!-- Ingest Mode Selector -->
          <div class="flex flex-col gap-1.5">
            <label class="font-mono gw-type-body-md text-neutral-400r flex justify-between">
              <span>生成逻辑模式 (INGEST MODE)</span>
              <span class="text-gold-dim">${esc(selectedMode.key.toUpperCase())}</span>
            </label>
            <div class="relative">
              <select class="w-full appearance-none bg-[#090a0d] text-neutral-200 font-mono gw-type-body-md px-3 py-2 rounded border border-white/5 shadow-inner focus:outline-none focus:border-gold-primary/40 cursor-pointer" data-script-mode aria-label="选择生成逻辑模式">
                ${modeOptions}
              </select>
              ${iconSvg('unfold_more', 'w-4 h-4 absolute right-2.5 top-2.5 text-neutral-500 pointer-events-none')}
            </div>
          </div>

          <!-- Chiseled Text Input Bay -->
          <div class="flex flex-col gap-1.5">
            <label class="font-mono gw-type-body-md text-neutral-400r flex justify-between">
              <span>剧本母题与输入标头 (INGEST CAVITY)</span>
              <span class="font-mono text-neutral-500" id="scriptDraftCharCount">CHARS: ${charCount}/120</span>
            </label>
            <div class="bay-inset p-1.5 rounded">
              <textarea class="gw-text-surface w-full font-body p-2 resize-none" data-script-draft data-gw-text-surface placeholder="输入全集核心叙事核心..." rows="3">${esc(data.scriptDraft || pipeline.seed || '')}</textarea>
            </div>
          </div>

          <!-- Tactile Hardware Knobs & Precision Sliders (3 Knobs Array) -->
          <div class="bay-inset p-3.5 rounded flex flex-col gap-3.5">
            <div class="flex items-center justify-between">
              <span class="font-mono gw-type-body-sm text-gold-dimst">ANALOG ACTUATOR RACK</span>
              <span class="font-mono gw-type-body-sm text-brand-orange">CALIBRATION PASS</span>
            </div>
            <div class="knob-array-grid">
              <!-- Knob 1: Genre (题材预设) -->
              <div class="flex flex-col items-center gap-1.5">
                <span class="font-mono gw-type-body-sm text-neutral-400">题材预设</span>
                <div class="relative w-16 h-16 rounded-full bg-[#181a22] flex items-center justify-center shadow-[0_6px_16px_rgba(0,0,0,0.8),inset_0_1px_2px_rgba(255,255,255,0.15)] cursor-pointer group" data-knob="genre" role="button" tabindex="0" title="点击切换题材预设">
                  <svg class="absolute inset-0 w-full h-full pointer-events-none" style="transform: rotate(${genreAngle}deg);" viewBox="0 0 64 64">
                    <circle cx="32" cy="32" fill="none" r="26" stroke="#252934" stroke-dasharray="2 4" stroke-width="2.5"></circle>
                    <circle cx="32" cy="32" fill="none" r="26" stroke="#dfc384" stroke-dasharray="110 180" stroke-linecap="round" stroke-width="2.5"></circle>
                  </svg>
                  <div class="w-11 h-11 rounded-full bg-[#101217] shadow-[inset_0_2px_3px_rgba(255,255,255,0.1),0_3px_6px_rgba(0,0,0,0.9)] flex items-center justify-center relative">
                    <div class="absolute top-1 w-1 h-2 bg-gold-primary rounded-full shadow-[0_0_4px_#dfc384]"></div>
                    ${iconSvg('theater_comedy', 'w-3.5 h-3.5 text-gold-dim')}
                  </div>
                </div>
                <div class="bg-[#121419] px-2 py-0.5 rounded border border-white/5">
                  <span class="font-mono gw-type-body-sm text-gold-light font-semibold">${esc(currentGenre)}</span>
                </div>
                <input type="hidden" data-script-genre value="${esc(currentGenre)}">
              </div>

              <!-- Knob 2: Style (视听风格) -->
              <div class="flex flex-col items-center gap-1.5">
                <span class="font-mono gw-type-body-sm text-neutral-400">视听风格</span>
                <div class="relative w-16 h-16 rounded-full bg-[#181a22] flex items-center justify-center shadow-[0_6px_16px_rgba(0,0,0,0.8),inset_0_1px_2px_rgba(255,255,255,0.15)] cursor-pointer group" data-knob="style" role="button" tabindex="0" title="点击切换视听风格">
                  <svg class="absolute inset-0 w-full h-full pointer-events-none" style="transform: rotate(${styleAngle}deg);" viewBox="0 0 64 64">
                    <circle cx="32" cy="32" fill="none" r="26" stroke="#252934" stroke-dasharray="2 4" stroke-width="2.5"></circle>
                    <circle cx="32" cy="32" fill="none" r="26" stroke="#dfc384" stroke-dasharray="130 180" stroke-linecap="round" stroke-width="2.5"></circle>
                  </svg>
                  <div class="w-11 h-11 rounded-full bg-[#101217] shadow-[inset_0_2px_3px_rgba(255,255,255,0.1),0_3px_6px_rgba(0,0,0,0.9)] flex items-center justify-center relative">
                    <div class="absolute top-1 right-2 w-1 h-2 bg-gold-primary rounded-full shadow-[0_0_4px_#dfc384] rotate-45"></div>
                    ${iconSvg('videocam', 'w-3.5 h-3.5 text-gold-dim')}
                  </div>
                </div>
                <div class="bg-[#121419] px-2 py-0.5 rounded border border-white/5">
                  <span class="font-mono gw-type-body-sm text-gold-light font-semibold">${esc(currentStyle)}</span>
                </div>
                <input type="hidden" data-script-style value="${esc(currentStyle)}">
              </div>

              <!-- Knob 3: Duration (单集时长) -->
              <div class="flex flex-col items-center gap-1.5">
                <span class="font-mono gw-type-body-sm text-neutral-400">单集时长</span>
                <div class="relative w-16 h-16 rounded-full bg-[#181a22] flex items-center justify-center shadow-[0_6px_16px_rgba(0,0,0,0.8),inset_0_1px_2px_rgba(255,255,255,0.15)] cursor-pointer group" data-knob="duration" role="button" tabindex="0" title="点击切换单集时长">
                  <svg class="absolute inset-0 w-full h-full pointer-events-none" style="transform: rotate(${durationAngle}deg);" viewBox="0 0 64 64">
                    <circle cx="32" cy="32" fill="none" r="26" stroke="#252934" stroke-dasharray="2 4" stroke-width="2.5"></circle>
                    <circle cx="32" cy="32" fill="none" r="26" stroke="#dfc384" stroke-dasharray="60 180" stroke-linecap="round" stroke-width="2.5"></circle>
                  </svg>
                  <div class="w-11 h-11 rounded-full bg-[#101217] shadow-[inset_0_2px_3px_rgba(255,255,255,0.1),0_3px_6px_rgba(0,0,0,0.9)] flex items-center justify-center relative">
                    <div class="absolute left-1.5 top-4 w-2 h-1 bg-gold-primary rounded-full shadow-[0_0_4px_#dfc384]"></div>
                    ${iconSvg('timer', 'w-3.5 h-3.5 text-gold-dim')}
                  </div>
                </div>
                <div class="bg-[#121419] px-2 py-0.5 rounded border border-white/5">
                  <span class="font-mono gw-type-body-sm text-gold-light font-semibold">${esc(currentDuration)}</span>
                </div>
                <input type="hidden" data-script-duration value="${esc(currentDuration)}">
              </div>
            </div>

            <!-- Physical Linear Slider Track -->
            <div class="flex flex-col gap-1 pt-1">
              <div class="flex justify-between font-mono gw-type-body-sm text-neutral-400">
                <span>DENSITY BUS</span>
                <span data-script-pacing-label>PACING: ${esc(currentPacing)} SPEED</span>
              </div>
              <div class="h-2.5 w-full bg-[#090a0d] rounded-full p-0.5 border border-white/5 relative flex items-center">
                <div class="h-full bg-gradient-to-r from-gold-dim to-gold-primary rounded-full shadow-[0_0_6px_#dfc384]" style="width: ${Math.max(0, pacingIdx / (SCRIPT_PACINGS.length - 1) * 100)}%"></div>
                <div class="absolute -ml-1.5 w-3 h-5 bg-[#252933] rounded border border-gold-primary/50 shadow-[0_2px_4px_rgba(0,0,0,0.9)] flex items-center justify-center cursor-ew-resize" style="left: ${Math.max(0, pacingIdx / (SCRIPT_PACINGS.length - 1) * 100)}%">
                  <div class="w-0.5 h-2.5 bg-gold-primary"></div>
                </div>
                <input class="absolute inset-0 z-10 h-6 w-full cursor-ew-resize opacity-0" type="range" data-script-pacing min="0" max="${SCRIPT_PACINGS.length - 1}" step="1" value="${pacingIdx}" aria-label="节奏" title="调整节奏">
              </div>
            </div>
          </div>

          <!-- Generate and automatically save the resulting script version. -->
          <div class="flex items-center gap-3 pt-1">
            <button class="hw-btn hw-btn-gold flex-1 flex items-center justify-center gap-2 cursor-pointer" type="button" data-stage-${stage.status === 'queued' ? 'start' : 'retry'}="script" data-pipeline-id="${esc(pipeline.pipeline_id)}" ${generatingScript ? 'disabled aria-busy="true"' : ''}>
              ${iconSvg(hasGeneratedScript ? 'replay' : 'play_arrow', 'w-4 h-4')}
              <span>${generatingScript ? '生成中…' : hasGeneratedScript ? '重新生成' : '生成剧本'}</span>
            </button>
          </div>

          <p class="font-mono gw-type-body-sm text-neutral-500 leading-tight">
            当前模式调用: ${esc(promptDocument(pipeline, selectedMode.prompt).name)}。生成请求直接发送至当前选中文本模型，结果会自动回写到右侧视窗并归档为剧本资产。
          </p>
        </section>

        <!-- Right Screenplay Terminal Viewport (7 Cols) -->
        <section class="stitch-viewport-right champagne-card rounded-lg p-4 flex flex-col justify-between gap-3 relative">
          <!-- Top Bezel & Indicator Bay -->
          <div class="flex items-center justify-between pb-2 border-b border-white/5">
            <div class="flex items-center gap-2.5">
              <div class="flex items-center gap-1.5 bg-[#090a0d] px-2 py-0.5 rounded border border-white/5">
                <span class="w-1.5 h-1.5 rounded-full bg-gold-primary shadow-[0_0_6px_#dfc384]"></span>
                <span class="font-mono gw-type-body-sm text-gold-primary font-boldst">LIVE CRT BUFFER</span>
              </div>
              <span class="font-display gw-type-body-md text-neutral-200 font-semibold">生成结果视窗 (${output ? '已回写，可继续编辑' : '完成生成后显示'})</span>
            </div>
            <div class="flex items-center gap-2.5">
              <button type="button" class="hw-btn hw-btn-sm cursor-pointer" data-toggle-script-editor title="在富文本排版与纯文本源码编辑之间切换">
                ${state.scriptEditorMode === 'edit' ? '预览排版' : '编辑源码'}
              </button>
              <span class="font-mono gw-type-body-sm text-gold-dim">BUFFER ID: SCR-${esc(pipeline.pipeline_id.slice(-5).toUpperCase())}</span>
              <div class="flex items-center gap-1.5 bg-[#090a0d] px-2 py-0.5 rounded border border-white/5">
                <span class="w-1.5 h-1.5 rounded-full ${syncState.backendText ? 'bg-brand-green' : syncState.localText ? 'bg-brand-orange' : 'bg-neutral-600'}"></span>
                <span class="font-mono gw-type-body-sm text-neutral-300 font-bold">${syncState.backendText ? (syncState.state === 'diverged' ? `已入库 v${s2Version} · 有未同步草稿` : `已入库 S2 v${s2Version}`) : (syncState.localText ? '仅本地草稿' : '待就绪')}</span>
              </div>
            </div>
          </div>${syncBannerHtml}

          <!-- Screenplay Document Scrollport -->
          <div class="gw-text-surface gw-text-surface--readonly p-3.5 rounded h-[340px] overflow-y-auto flex flex-col gap-3 font-body select-text" data-gw-text-surface>
            ${state.scriptEditorMode === 'edit' ? `<textarea class="gw-text-surface gw-text-surface--mono w-full h-full p-1 resize-none select-text custom-scrollbar" data-script-output data-gw-text-surface placeholder="剧本正文会显示在这里，生成完成后支持在此直接编辑与随时保存...">${esc(output)}</textarea>` : formatScreenplayHtml(output, pipeline)}
          </div>

          <!-- Action Footer: Checksum & High-End Submit Audit Ignition Button -->
          <div class="flex items-center justify-between pt-2 border-t border-white/5">
            <div class="flex items-center gap-2">
              ${iconSvg('terminal', 'w-3.5 h-3.5 text-neutral-500')}
              <span class="font-mono gw-type-body-sm text-neutral-500">CHECKSUM: 0x${checksum(output || pipeline.pipeline_id)}</span>
            </div>
            <!-- Submit Audit Button -->
            <button class="hw-btn hw-btn-gold btn-size-lg flex items-center gap-2.5 cursor-pointer" type="button" data-script-review>
              ${iconSvg('cyclone', 'w-[18px] h-[18px]', 18)}
              <span>送审 (SUBMIT AUDIT)</span>
            </button>
          </div>
        </section>
      </div>

      <!-- ===================================================================== -->
      <!-- BOTTOM HARDWARE INSPECTION RACK (AUDIT AGENT SECTION)                 -->
      <!-- ===================================================================== -->
      <section class="champagne-card rounded-lg p-4 flex flex-col gap-4">
        <!-- Header of Inspection Module -->
        <div class="flex items-center justify-between pb-2 border-b border-white/5">
          <div class="flex items-center gap-2.5">
            <div class="w-2 h-2 rounded-full ${isPass ? 'bg-brand-green shadow-[0_0_8px_#22c55e]' : 'bg-brand-red shadow-[0_0_8px_#ef4444]'}"></div>
            <span class="font-display gw-type-body-md text-neutral-200 font-bold">审核结果机架面板</span>
            <span class="font-mono gw-type-body-sm text-gold-dim">[AUDIT AGENT 审计总线]</span>
          </div>
          <div class="flex items-center gap-2 bg-[#090a0d] px-2.5 py-1 rounded border border-white/5">
            <span class="font-mono gw-type-body-sm text-neutral-500">PROTOCOL</span>
            <span class="font-mono gw-type-body-sm text-gold-primary">AUDIT_CRITIQUE_MK4</span>
          </div>
        </div>
        <!-- Telemetry Master Grid -->
        <div class="stitch-audit-grid">
          <!-- Left Dial: Composite Score Gauge (3 Cols) -->
          <div class="bay-inset p-3.5 rounded flex flex-col items-center justify-center relative">
            <span class="font-mono gw-type-body-sm text-neutral-400st mb-2">综合质量评分 (OVERALL)</span>
            <!-- Amber Gold Circular Dial -->
            <div class="relative w-32 h-32 flex items-center justify-center">
              <svg class="w-full h-full -rotate-90 pointer-events-none" viewBox="0 0 100 100">
                <circle cx="50" cy="50" fill="none" r="40" stroke="#232733" stroke-dasharray="195 260" stroke-linecap="round" stroke-width="7"></circle>
                <circle class="drop-shadow-[0_0_8px_rgba(223,195,132,0.4)]" cx="50" cy="50" fill="none" r="40" stroke="${hasReview ? (isPass ? '#22c55e' : '#dfc384') : '#333742'}" stroke-dasharray="${dashLength} 260" stroke-linecap="round" stroke-width="7"></circle>
              </svg>
              <div class="absolute flex flex-col items-center">
                <span class="font-display gw-type-headline-lg font-bold text-gold-lighter leading-none">${scoreVal}</span>
                <span class="font-mono gw-type-body-sm text-neutral-500 mt-0.5">/ 100 PTS</span>
              </div>
            </div>
            <!-- Warning Plaque Badge -->
            <div class="mt-2.5 flex flex-col items-center gap-0.5 ${hasReview ? (isPass ? 'bg-brand-green/10 border border-brand-green/30' : 'bg-brand-red/10 border border-brand-red/30') : 'bg-neutral-800/40 border border-white/10'} px-3 py-1 rounded">
              <div class="flex items-center gap-1.5 ${hasReview ? (isPass ? 'text-brand-green' : 'text-brand-red') : 'text-neutral-400'}">
                ${iconSvg(hasReview ? (isPass ? 'check_circle' : 'warning') : 'schedule', 'w-3.5 h-3.5')}
                <span class="font-mono gw-type-body-md font-bold">${hasReview ? (isPass ? '审核通过' : '审核未通过') : '待送审'}</span>
              </div>
              <span class="font-mono gw-type-body-sm text-neutral-400">${esc(review?.at ? dateTime(review.at) : '等待发起送审')}</span>
            </div>
          </div>
          <!-- Right Multi-Channel Gauge Array: 6 Dimensions (9 Cols) -->
          <div class="stitch-dimensions-grid">
            ${dimCards}
          </div>
        </div>
        <!-- 4 Critical Revision Checklist Cards -->
        <div class="bay-inset p-3 rounded flex flex-col gap-2">
          <div class="flex items-center justify-between pb-1.5 border-b border-white/5">
            <span class="font-mono gw-type-body-sm text-brand-redr font-bold flex items-center gap-1.5">
              ${iconSvg('flag', 'w-3.5 h-3.5')}
              <span>审计核心问题排查清单 (CRITICAL ISSUES DETECTED)</span>
            </span>
            <span class="font-mono gw-type-body-sm text-neutral-500">${problems.length} ENTRIES PENDING REVISION</span>
          </div>
          <div class="stitch-problems-grid">
            ${problemCards}
          </div>
        </div>

        <!-- Bottom Action Bar for Revision & Next -->
        <div class="flex items-center justify-end gap-3 pt-2 border-t border-white/5">
          <button class="hw-btn flex items-center gap-2 cursor-pointer" type="button" data-revise-script>
            ${iconSvg('auto_fix_high', 'w-4 h-4 text-gold-primary')}
            <span>按意见修改</span>
          </button>
          <button class="hw-btn hw-btn-gold flex items-center gap-2 cursor-pointer" type="button" data-confirm-next>
            <span>确认，进入下一步</span>
            ${iconSvg('arrow_forward', 'w-4 h-4')}
          </button>
        </div>
      </section>

      <!-- History Versions Strip -->
      <div class="stitch-history-bar">
        <div class="stitch-history-left">
          ${iconSvg('history', 'w-3.5 h-3.5 text-gold-dim')}
          <span class="text-gold-dim font-bold">历史版本:</span>
          <div class="flex items-center gap-1.5 flex-wrap">
            ${data.history.filter(item => item.type === 'script-review' || item.type === 'script-generated' || item.type === 'script-revised').slice(0, 8).map(item => `<button type="button" class="hw-btn cursor-pointer" data-history-item="${esc(item.at)}">${esc(item.type === 'script-review' ? `审核 ${item.score}分` : item.type === 'script-revised' ? '按意见修改' : '生成版本')} · ${esc(dateTime(item.at))}</button>`).join('') || '<span class="text-neutral-600">首次生成后将保留历史版本</span>'}
          </div>
        </div>
        <span class="text-neutral-600 gw-type-body-sm">ROLLBACK READY</span>
      </div>

      <!-- Footer Strip -->
      <footer class="w-full mt-6 pt-3 pb-1 border-t border-white/5 flex items-center justify-between text-neutral-500 font-mono gw-type-body-sm">
        <div class="flex items-center gap-3">
          <span class="text-gold-dim">GODS' WORKBENCH ARCHITECTURE</span>
          <span>SYS-REV 4.8.2-NEO</span>
        </div>
        <div class="flex items-center gap-4">
          <span>CLOCK: ATOMIC LOCK 10MHz</span>
          <span>© 2026 ALL RIGHTS RESERVED</span>
        </div>
      </footer>
    </section>`;
  }


    return {
      formatScreenplayHtml,
      scriptMarkup
    };
  };
})();
