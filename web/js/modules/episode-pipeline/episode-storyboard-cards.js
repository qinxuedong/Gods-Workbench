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

  mods.storyboardCards = function (ctx) {
    const { STAGES, esc } = ctx;
    const iconSvg = (...a) => ctx.iconSvg(...a);
    const modelOptions = (...a) => ctx.modelOptions(...a);
    const renderStoryboardModelBadge = (...a) => ctx.renderStoryboardModelBadge(...a);
    const selectedProviderModel = (...a) => ctx.selectedProviderModel(...a);

  function storyboardModelSelector(pipeline, stage) {
    const spec = STAGES.find(item => item.key === stage.stage) || {};
    const modelKind = stage.modelKind || spec.modelKind || 'text';
    const options = modelOptions(modelKind);
    const selected = selectedProviderModel(pipeline, stage.stage, modelKind);
    return `<div class="flex items-center bg-[#07080c] border border-[#242735] px-3 py-1.5 rounded-lg shadow-inner gap-2.5">
      <span class="font-mono gw-type-body-sm text-[#717688]">文本推理模型</span>
      <select class="bg-[#14161f] border border-gold-primary/30 text-gold-light font-mono gw-type-body-md font-semibold rounded px-2 py-0.5 focus:outline-none focus:border-gold-primary cursor-pointer" data-stage-model="video" aria-label="选择文本推理模型" ${options.length ? '' : 'disabled'}>
        ${options.length ? options.map(item => `<option value="${esc(`${item.provider_id}:::${item.model}`)}"${item.provider_id === selected.provider_id && item.model === selected.model ? ' selected' : ''}>${esc(item.provider_name)} / ${esc(item.label)}</option>`).join('') : '<option>未配置模型</option>'}
      </select>
      <div class="h-4 w-px bg-[#20232f]"></div>
      <div class="flex items-center gap-1.5 pl-0.5">
        ${renderStoryboardModelBadge(options, selected)}

      </div>
    </div>`;
  }

  function storyboardOutlineCard(label, key, num, value, placeholder, tag) {
    return `<div class="w-full bg-[#11131a] rounded-lg p-3 border storyboard-outline-card transition-all shadow-md group" data-outline-field-wrap="${esc(key)}">
      <div class="flex items-center justify-between pb-2 border-b border-[#181a24]">
        <div class="flex items-center gap-2">
          <span class="font-mono gw-type-body-sm px-2 py-0.5 bg-gold-primary/20 text-gold-light font-extrabold border border-gold-primary/40 rounded">${esc(num)}</span>
          <span class="font-display font-bold gw-type-body-md text-gold-light">${esc(label)}</span>
          <span class="font-mono gw-type-body-sm text-[#6d7283]">${esc(tag)}</span>
        </div>
        <button class="hw-btn flex items-center gap-1 cursor-pointer" type="button" data-outline-expand aria-expanded="true">
          <span>收起</span>
          ${iconSvg('unfold_more', 'w-3 h-3 text-gold-dim')}
        </button>
      </div>
      <div class="outline-field-body pt-2.5">
        <div class="gw-text-surface-shell p-1.5">
          <textarea class="gw-text-surface w-full font-body p-2 resize-y" data-outline-field="${esc(key)}" data-gw-text-surface rows="3" placeholder="${esc(placeholder)}">${esc(value)}</textarea>
        </div>
      </div>
    </div>`;
  }

  function storyboardActsCard(acts) {
    return `<div class="w-full bg-[#11131a] rounded-lg p-3 border storyboard-outline-card transition-all shadow-md" data-outline-field-wrap="fiveActs">
      <div class="flex items-center justify-between pb-2 border-b border-[#181a24]">
        <div class="flex items-center gap-2">
          <span class="font-mono gw-type-body-sm px-2 py-0.5 bg-[#1e2230] text-gold-light font-extrabold border border-[#2e3448] rounded">04</span>
          <span class="font-display font-bold gw-type-body-md text-gold-light">五幕结构 (每行一条逐条展开)</span>
          <span class="font-mono gw-type-body-sm text-[#6d7283]">5-ACT DRAMATIC BEATS</span>
        </div>
        <button class="hw-btn flex items-center gap-1 cursor-pointer" type="button" data-outline-expand aria-expanded="true">
          <span>收起</span>
          ${iconSvg('unfold_more', 'w-3 h-3 text-gold-dim')}
        </button>
      </div>
      <div class="outline-field-body flex flex-col gap-2 pt-2.5">
        ${acts.map((act, index) => `<div class="gw-text-surface-shell flex items-start gap-2.5 p-2">
          <span class="font-mono gw-type-body-sm ${index === 1 ? 'bg-gold-primary/20 text-gold-light border-gold-primary/40' : index === 2 ? 'bg-amber-500/20 text-amber-300 border-amber-500/40' : 'gw-text-surface-badge'} border px-2 py-0.5 rounded shrink-0 font-bold">第 ${index + 1} 幕</span>
          <textarea class="gw-text-surface flex-1 p-1.5 resize-y" data-outline-act="${index}" data-gw-text-surface rows="2" placeholder="第 ${index + 1} 幕推进情节">${esc(act)}</textarea>
        </div>`).join('')}
      </div>
    </div>`;
  }

  function storyboardShotCard(shot, index) {
    return `<article class="storyboard-shot-card bg-gradient-to-b from-[#14161f] to-[#0c0d12] border border-[#222634] rounded-xl p-4 shadow-[0_8px_20px_rgba(0,0,0,0.7)] flex flex-col gap-3 group">
      <!-- 头部：镜号、时长、镜头类型 -->
      <div class="flex items-center justify-between pb-2 border-b border-[#1c1f2b]">
        <div class="flex items-center gap-2">
          <span class="w-2 h-2 rounded-full bg-gold-primary shadow-[0_0_6px_#dfc384]"></span>
          <span class="font-mono gw-type-body-sm font-bold text-gold-light">分镜 #${String(index + 1).padStart(2, '0')}</span>
          <span class="font-mono gw-type-body-sm px-1.5 py-0.5 bg-[#1b1e2a] text-[#a0a5b8] border border-[#2b3042] rounded">${esc(shot.shotType || 'A')} 类镜头</span>
        </div>
        <div class="flex items-center gap-1.5 bg-[#090a0e] px-2.5 py-0.5 rounded border border-[#1f222e]">
          ${iconSvg('timer', 'w-3.5 h-3.5 text-gold-dim')}
          <span class="font-mono gw-type-body-sm text-gold-primary font-bold">${Number(shot.duration || 8)}s</span>
        </div>
      </div>

      <!-- 参数调整格栅：标题、机位、景别、运动、转场 -->
      <div class="grid grid-cols-2 sm:grid-cols-5 gap-2 font-mono gw-type-body-sm">
        <div class="flex flex-col gap-1 col-span-2 sm:col-span-1">
          <span class="gw-type-body-sm text-[#6d7283]">镜头标题</span>
          <input class="bg-[#090b10] border border-[#222532] focus:border-gold-primary/50 text-[#e1e4ed] px-2 py-1 rounded gw-type-body-md focus:outline-none" data-shot-field="title" data-shot-id="${esc(shot.id)}" value="${esc(shot.title)}" placeholder="镜头简述">
        </div>
        <div class="flex flex-col gap-1">
          <span class="gw-type-body-sm text-[#6d7283]">机位视点</span>
          <input class="bg-[#090b10] border border-[#222532] focus:border-gold-primary/50 text-[#e1e4ed] px-2 py-1 rounded gw-type-body-md focus:outline-none" data-shot-field="camera" data-shot-id="${esc(shot.id)}" value="${esc(shot.camera)}" placeholder="如 平视/仰拍">
        </div>
        <div class="flex flex-col gap-1">
          <span class="gw-type-body-sm text-[#6d7283]">景别规模</span>
          <input class="bg-[#090b10] border border-[#222532] focus:border-gold-primary/50 text-[#e1e4ed] px-2 py-1 rounded gw-type-body-md focus:outline-none" data-shot-field="scene" data-shot-id="${esc(shot.id)}" value="${esc(shot.scene)}" placeholder="如 特写/中景">
        </div>
        <div class="flex flex-col gap-1">
          <span class="gw-type-body-sm text-[#6d7283]">运镜动作</span>
          <input class="bg-[#090b10] border border-[#222532] focus:border-gold-primary/50 text-[#e1e4ed] px-2 py-1 rounded gw-type-body-md focus:outline-none" data-shot-field="movement" data-shot-id="${esc(shot.id)}" value="${esc(shot.movement)}" placeholder="如 推进/固定">
        </div>
        <div class="flex flex-col gap-1">
          <span class="gw-type-body-sm text-[#6d7283]">转场意图</span>
          <input class="bg-[#090b10] border border-[#222532] focus:border-gold-primary/50 text-[#e1e4ed] px-2 py-1 rounded gw-type-body-md focus:outline-none" data-shot-field="transition" data-shot-id="${esc(shot.id)}" value="${esc(shot.transition)}" placeholder="如 硬切/闪白">
        </div>
      </div>

      <!-- 关键节拍描述区 -->
      <div class="flex flex-col gap-1">
        <div class="flex items-center justify-between gw-type-body-sm font-mono text-[#6d7283]">
          <span>关键节拍与剧本内容 (KEY BEATS)</span>
          <span>SHOT-ID: ${esc(shot.id)}</span>
        </div>
        <div class="bg-[#07080c] p-2.5 rounded-lg border border-[#1a1c26] shadow-inner">
          <textarea class="w-full bg-transparent border-0 text-[#d4d8e5] gw-type-body-sm leading-relaxed focus:outline-none focus:ring-0 resize-y" data-shot-field="content" data-shot-id="${esc(shot.id)}" rows="3" placeholder="填写该镜头的关键动作、台词与身位节拍">${esc(shot.content || shot.beats)}</textarea>
        </div>
      </div>
    </article>`;
  }

    return {
      storyboardActsCard,
      storyboardModelSelector,
      storyboardOutlineCard,
      storyboardShotCard
    };
  };
})();
