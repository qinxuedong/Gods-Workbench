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

  mods.assetsView = function (ctx) {
    const { NON_JIMENG_IMAGE_PROTOCOL_ERROR, esc } = ctx;
    const assetGenerate = (...a) => ctx.assetGenerate(...a);
    const assetTypeLabel = (...a) => ctx.assetTypeLabel(...a);
    const buildAssetsStageMeta = (...a) => ctx.buildAssetsStageMeta(...a);
    const iconSvg = (...a) => ctx.iconSvg(...a);
    const isSupportedAssetImageSelection = (...a) => ctx.isSupportedAssetImageSelection(...a);
    const localData = (...a) => ctx.localData(...a);
    const modelOptions = (...a) => ctx.modelOptions(...a);
    const renderAssetsTextModelBadge = (...a) => ctx.renderAssetsTextModelBadge(...a);
    const renderAssetsTextModelStatus = (...a) => ctx.renderAssetsTextModelStatus(...a);
    const selectedProviderModel = (...a) => ctx.selectedProviderModel(...a);
    const state = ctx.state;
    const statusClass = (...a) => ctx.statusClass(...a);
    const toast = (...a) => ctx.toast(...a);

  function assetGroupFilter(pipeline, data) {
    const groups = [
      { key: 'all', label: '全部', count: data.assets.length },
      { key: 'character', label: '角色', count: data.assets.filter(item => item.type === 'character').length },
      { key: 'scene', label: '场景', count: data.assets.filter(item => item.type === 'scene').length },
      { key: 'prop', label: '道具', count: data.assets.filter(item => item.type === 'prop').length },
      { key: 'other', label: '其他', count: data.assets.filter(item => item.type === 'other').length }
    ];
    const selected = state.assetGroups[pipeline.pipeline_id] || 'all';

    return `<div class="btn-segmented-deck flex flex-wrap" role="tablist" aria-label="资产分类筛选">
      ${groups.map(grp => {
        const isActive = selected === grp.key;
        if (isActive) {
          return `<button class="btn-segmented-item active" type="button" role="tab" aria-selected="true" data-asset-group="${esc(grp.key)}" data-pipeline-id="${esc(pipeline.pipeline_id)}">
            <span>${esc(grp.label)}</span>
            <span class="px-1.5 py-0.5 rounded-full bg-primary text-[#1a1308] gw-type-body-md font-bold">${grp.count}</span>
          </button>`;
        } else {
          return `<button class="btn-segmented-item" type="button" role="tab" aria-selected="false" data-asset-group="${esc(grp.key)}" data-pipeline-id="${esc(pipeline.pipeline_id)}">
            <span>${esc(grp.label)}</span>
            <span class="px-1.5 py-0.5 rounded-full bg-[#101218] text-[#71695b] gw-type-body-sm">${grp.count}</span>
          </button>`;
        }
      }).join('')}
    </div>`;
  }

  function assetCard(asset, pipeline, index) {
    const pipelineId = esc(pipeline.pipeline_id);
    const assetId = esc(asset.id);
    const idFormatted = String((index !== undefined ? index : 0) + 1).padStart(2, '0');
    const isReady = asset.status === 'ready' || Boolean(asset.preview);
    const isRunning = asset.status === 'running';

    let statusBadge = '';
    if (isRunning) {
      statusBadge = `<div class="flex items-center gap-1.5 bg-[#050609] px-2.5 py-1 rounded border border-[#1b1f2b] shadow-[inset_0_1px_2px_rgba(0,0,0,0.8)]">
        <span class="w-2 h-2 rounded-full bg-primary animate-ping"></span>
        <span class="font-mono gw-type-body-sm text-primary font-bold">● 生成中</span>
      </div>`;
    } else if (isReady) {
      statusBadge = `<div class="flex items-center gap-1.5 bg-[#050609] px-2.5 py-1 rounded border border-[#1b1f2b] shadow-[inset_0_1px_2px_rgba(0,0,0,0.8)]">
        <span class="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_6px_#34d399]"></span>
        <span class="font-mono gw-type-body-sm text-emerald-400 font-bold">已就绪</span>
      </div>`;
    } else {
      statusBadge = `<div class="flex items-center gap-1.5 bg-[#050609] px-2.5 py-1 rounded border border-[#1b1f2b] shadow-[inset_0_1px_2px_rgba(0,0,0,0.8)]">
        <span class="w-2 h-2 rounded-full bg-[#625c50]"></span>
        <span class="font-mono gw-type-body-sm text-[#8a8274] font-bold">待生成</span>
      </div>`;
    }

    const typeLabel = assetTypeLabel(asset.type);
    let typeIcon = 'view_in_ar';
    let typeColor = 'text-primary';
    if (asset.type === 'scene') {
      typeIcon = 'apartment';
      typeColor = 'text-[#ffb689]';
    } else if (asset.type === 'prop') {
      typeIcon = 'mouse';
      typeColor = 'text-[#c3e7ff]';
    } else if (asset.type === 'character') {
      typeIcon = 'view_in_ar';
      typeColor = 'text-primary';
    } else {
      typeIcon = 'category';
      typeColor = 'text-[#d7c59f]';
    }

    let viewPort = '';
    if (asset.preview) {
      viewPort = `<div class="relative w-full h-[220px] rounded-lg bg-[#050608] border border-[#1e2330] overflow-hidden shadow-[inset_0_3px_8px_rgba(0,0,0,0.95)] cursor-pointer group-hover:border-primary/40 transition-colors" data-asset-image data-pipeline-id="${pipelineId}" data-asset-id="${assetId}">
        <img class="w-full h-full object-cover object-center group-hover:scale-105 transition-transform duration-500" src="${esc(asset.preview)}" alt="${esc(asset.name)}" loading="lazy" title="双击查看大图">
        <div class="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-[#06070a] via-[#06070a]/80 to-transparent p-2 flex items-center justify-between pointer-events-none">
          <span class="font-mono gw-type-body-sm text-primary font-bold">RENDER TILE: 09/09</span>
          <span class="font-mono gw-type-body-sm text-[#938b7d]">LATENT READY</span>
        </div>
      </div>`;
    } else if (isRunning) {
      viewPort = `<div class="w-full h-[220px] rounded-lg bg-[#050608] border border-[#1e2330] overflow-hidden shadow-[inset_0_3px_8px_rgba(0,0,0,0.95)] flex flex-col items-center justify-center gap-2">
        <div class="w-10 h-10 rounded-full border-2 border-primary/30 border-t-primary animate-spin"></div>
        <span class="font-mono gw-type-body-sm text-primaryst font-bold">渲染采样中...</span>
        <span class="font-mono gw-type-body-sm text-[#716a5e]">LATENT SAMPLING 32/40</span>
      </div>`;
    } else {
      viewPort = `<div class="w-full h-[220px] rounded-lg bg-[#050608] border border-[#1c202c] shadow-[inset_0_3px_8px_rgba(0,0,0,0.95)] flex flex-col items-center justify-center gap-2 text-[#797365] group-hover:${typeColor} transition-colors cursor-pointer" data-asset-preview data-pipeline-id="${pipelineId}" data-asset-id="${assetId}">
        <div class="w-12 h-12 rounded-full bg-[#12151e] border border-[#232837] flex items-center justify-center shadow-[inset_0_1px_2px_rgba(255,255,255,0.08),0_4px_8px_rgba(0,0,0,0.7)] group-hover:border-primary/40 group-hover:scale-105 transition-all">
          ${iconSvg(typeIcon, 'w-6 h-6 text-current', 24)}
        </div>
        <span class="font-mono gw-type-body-smst font-bold">待生成图片</span>
        <span class="font-mono gw-type-body-sm text-[#554f44]">双击卡片查看设定</span>
      </div>`;
    }

    let genBtnClass = 'cursor-wait';
    let genBtnInner = `${iconSvg('draw', 'w-3.5 h-3.5 shrink-0')}<span>${isReady ? '重新生成' : (asset.status === 'running' ? '生成中' : '生成资产')}</span>`;
    if (isRunning) {
      genBtnClass = 'cursor-wait';
      genBtnInner = `${iconSvg('refresh', 'w-3.5 h-3.5 shrink-0 animate-spin')}<span>${asset.status === 'running' ? '生成中' : '生成资产'}...</span>`;
    }

    return `<div class="flex-none w-[340px] bg-[#0c0e14] rounded-xl border border-[#222736] p-4 shadow-[0_14px_30px_rgba(0,0,0,0.85),inset_0_1px_1px_rgba(255,255,255,0.08)] flex flex-col justify-between gap-4 group relative asset-rack-card" tabindex="0" data-asset-card data-pipeline-id="${pipelineId}" data-asset-id="${assetId}" aria-label="${esc(asset.name)}，${esc(typeLabel)}">
      <span class="milled-screw absolute top-2.5 left-2.5"></span>
      <span class="milled-screw absolute top-2.5 right-2.5"></span>

      <div class="flex flex-col gap-3">
        <div class="flex items-center justify-between">
          ${statusBadge}
          <span class="font-mono gw-type-body-sm text-[#736c5f]">ASSET_ID #${idFormatted}</span>
        </div>

        ${viewPort}

        <div class="flex flex-col gap-1">
          <div class="flex items-center justify-between">
            <h3 class="font-display gw-type-body-lg font-bold text-[#f5ebd7] truncate" title="${esc(asset.name)}">${esc(asset.name)}</h3>
            <span class="px-2 py-0.5 rounded bg-[#151822] border border-[#282d3c] font-mono gw-type-body-sm ${typeColor} font-bold">${esc(typeLabel)}</span>
          </div>
          <p class="gw-type-body-sm text-[#9e9686] line-clamp-2 leading-relaxed" title="${esc(asset.prompt)}">${esc(asset.prompt)}</p>
        </div>
      </div>

      <div class="flex items-center gap-2 pt-2 border-t border-[#191c26]">
        <button class="hw-btn hw-btn-gold asset-generate-button flex-1 ${genBtnClass} flex items-center justify-center gap-1.5 cursor-pointer" type="button" data-asset-generate="${assetId}" data-pipeline-id="${pipelineId}" ${isRunning ? 'disabled' : ''}>
          ${genBtnInner}
        </button>
        <button class="hw-btn cursor-pointer" type="button" data-asset-upload="${assetId}" data-pipeline-id="${pipelineId}">
          上传本地
        </button>
      </div>
    </div>`;
  }

  function bindAssetTrackSync() {
    requestAnimationFrame(() => {
      const slider = document.getElementById('cardsSliderRack');
      const track = document.getElementById('hardwareTrack');
      const filament = document.getElementById('trackFilament');
      const thumb = document.getElementById('trackThumb');
      if (!slider || !track || !filament || !thumb) return;

      const updateSliderThumb = () => {
        const maxScroll = slider.scrollWidth - slider.clientWidth;
        if (maxScroll <= 0) {
          filament.style.width = '100%';
          thumb.style.left = '50%';
          return;
        }
        const progress = slider.scrollLeft / maxScroll;
        const percentage = Math.min(Math.max(progress * 100, 4), 96);
        filament.style.width = percentage + '%';
        thumb.style.left = percentage + '%';
      };

      slider.removeEventListener('scroll', slider._syncFn || (()=>{}));
      slider._syncFn = updateSliderThumb;
      slider.addEventListener('scroll', updateSliderThumb, { passive: true });

      track.onclick = (e) => {
        const rect = track.getBoundingClientRect();
        const clickX = e.clientX - rect.left;
        const progress = Math.min(Math.max(clickX / rect.width, 0), 1);
        const maxScroll = slider.scrollWidth - slider.clientWidth;
        slider.scrollTo({ left: maxScroll * progress, behavior: 'smooth' });
      };

      updateSliderThumb();
    });
  }

  async function batchGenerateAssets(pipeline) {
    const data = localData(pipeline);
    const pendingList = data.assets.filter(item => item.status !== 'ready' && !item.preview);
    if (!pendingList.length) { toast('所有资产图片均已生成完毕'); return; }
    const selection = selectedProviderModel(pipeline, 'asset_image', 'image');
    if (!selection.provider_id || !selection.model) { toast('请先在右上方选择图片模型', true); return; }
    if (!isSupportedAssetImageSelection(selection)) { toast(NON_JIMENG_IMAGE_PROTOCOL_ERROR, true); return; }
    const batchScopeGen = ctx.getAssetImageScopeGeneration();
    toast(`正在批量生成 ${pendingList.length} 项资产图片...`);
    let succeeded = 0, failed = 0;
    for (const item of pendingList) {
      if (batchScopeGen !== ctx.getAssetImageScopeGeneration()) break;
      try {
        if (await assetGenerate(pipeline, item.id, {rethrow: true})) succeeded += 1;
      } catch (err) {
        failed += 1;
        console.warn('批量生图遇到异常:', item.name, err);
      }
    }
    if (batchScopeGen === ctx.getAssetImageScopeGeneration() && failed > 0) toast(succeeded > 0 ? `批量生图完成：成功 ${succeeded} 项，失败 ${failed} 项` : `批量生图完成：全部 ${failed} 项失败`, true);
  }

  function assetsMarkup(pipeline, stage, data) {
    const selectedGroup = state.assetGroups[pipeline.pipeline_id] || 'all';
    const visibleAssets = selectedGroup === 'all' ? data.assets : data.assets.filter(item => item.type === selectedGroup);
    const _am = buildAssetsStageMeta(pipeline, stage, data); const {activeExtraction, extracting, hasTextModel, textModelDisplay, promptLink, s2MetaText, extractionBanner} = _am;
    // 无真实 providers 配置时**不得**回退到具体厂商/模型名（会让人误以为已选中某模型）。
    const textModel = _am.textModel;


    const imgModels = modelOptions('image');
    const selectedImgModel = selectedProviderModel(pipeline, 'asset_image', 'image');
    const imgModelDisplay = selectedImgModel.provider_name ? `${selectedImgModel.provider_name} / ${selectedImgModel.label || selectedImgModel.model}` : (imgModels[0] ? `${imgModels[0].provider_name} / ${imgModels[0].label}` : '未配置模型');
    const imgModelOptions = imgModels.length ? imgModels.map(item => `<option value="${esc(`${item.provider_id}:::${item.model}`)}"${item.provider_id === selectedImgModel.provider_id && item.model === selectedImgModel.model ? ' selected' : ''}>${esc(item.provider_name)} / ${esc(item.label)}</option>`).join('') : '<option value="">未配置模型</option>';

    const totalCount = data.assets.length;
    const pendingCount = data.assets.filter(item => item.status !== 'ready' && !item.preview).length;

    // 资产阶段元信息计算定义于同域同步模块

    return `<section class="stage stage-assets ${statusClass(stage.status)} w-full flex flex-col gap-5" id="stage-assets">
      <!-- TOP CONSOLE: 模型与管线配置条 (Chassis Upper Deck) -->
      <section class="w-full bg-[#0b0d12] rounded-xl border border-[#1f232e] p-4 shadow-[0_12px_28px_rgba(0,0,0,0.8),inset_0_1px_1px_rgba(255,255,255,0.06)] flex flex-col gap-4 relative">
        <span class="milled-screw absolute top-2.5 left-2.5"></span>
        <span class="milled-screw absolute top-2.5 right-2.5"></span>

        <div class="flex flex-wrap items-center justify-between gap-4 pb-3 border-b border-[#181b24]">
          <div class="flex flex-col gap-1">
            <div class="flex items-center gap-2">
              <span class="px-2 py-0.5 rounded bg-[#171a23] text-primary font-mono gw-type-body-md font-bold border border-primary/20">STEP MODULE 02</span>
              <span class="font-mono gw-type-body-sm text-[#7c7567]">NODE PIPELINE: ASSET_EXTRACT_V4</span>
            </div>
            <div class="flex items-baseline gap-3">
              <h1 class="font-display gw-type-headline-md font-bold text-[#f2ede4]">资产生成</h1>
              <span class="gw-type-body-sm text-primary/90 font-normal">${esc(promptLink)}</span>
            </div>
          </div>

          <div class="flex items-center gap-3">
            <div class="flex items-center gap-1.5 bg-[#06070a] p-1 rounded-lg border border-[#181b24] shadow-[inset_0_2px_4px_rgba(0,0,0,0.85)]">
              <button class="hw-btn flex items-center gap-1 cursor-pointer" type="button" data-goto-step="script" title="返回上一步：01 剧本生成">
                ${iconSvg('arrow_back', 'w-3 h-3')}
                <span>01 剧本</span>
              </button>
              <span class="text-[#2e3444] gw-type-body-sm">/</span>
              <span class="px-2 py-0.5 rounded bg-[#161923] gw-type-body-sm font-mono font-bold text-primary border border-primary/25 shadow-[inset_0_1px_1px_rgba(255,255,255,0.06)]">02 资产</span>
              <span class="text-[#2e3444] gw-type-body-sm">/</span>
              <button class="hw-btn flex items-center gap-1 cursor-pointer" type="button" data-goto-step="video" title="进入下一步：03 分镜脚本">
                <span>03 分镜</span>
                ${iconSvg('arrow_forward', 'w-3 h-3')}
              </button>
            </div>

            <div class="flex items-center gap-2.5 bg-[#06070a] px-3 py-1.5 rounded-lg border border-[#181b24] shadow-[inset_0_2px_4px_rgba(0,0,0,0.9)]">
              <div class="flex flex-col text-right">
                <span class="font-mono gw-type-body-sm text-[#716a5e]">COMPUTE BUS</span>
                <span class="font-mono gw-type-body-sm text-amber-300 font-bold" data-gw-degradation="not_integrated" title="未接入硬件遥测端点，无真实算力数据">未接入</span>
              </div>
              <div class="w-1.5 h-6 bg-[#13161f] rounded-full overflow-hidden flex flex-col justify-end p-0.5">
                <div class="w-full h-4/5 bg-[#ffb689] rounded-full shadow-[0_0_6px_#ffb689]"></div>
              </div>
            </div>
            <div class="flex items-center gap-2.5 bg-[#06070a] px-3 py-1.5 rounded-lg border border-[#181b24] shadow-[inset_0_2px_4px_rgba(0,0,0,0.9)]">
              <div class="flex flex-col text-right">
                <span class="font-mono gw-type-body-sm text-[#716a5e]">VRAM CACHE</span>
                <span class="font-mono gw-type-body-sm text-amber-300 font-bold" data-gw-degradation="not_integrated" title="未接入显存遥测端点，无真实显存占用数据">未接入</span>
              </div>
              <span class="w-2 h-2 rounded-full bg-primary animate-pulse shadow-[0_0_8px_#dfc384]"></span>
            </div>
          </div>
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-12 gap-3.5 items-center">
          <div class="lg:col-span-5 bg-[#07080c] p-2.5 rounded-lg border border-[#191c26] shadow-[inset_0_2px_5px_rgba(0,0,0,0.85)] flex flex-col gap-1.5">
            <div class="flex items-center justify-between">
              <span class="font-mono gw-type-body-sm text-[#857d6d]">文本模型 (EXTRACTION ENGINE)</span>
              ${renderAssetsTextModelStatus(hasTextModel)}




            </div>
            <div class="flex items-center justify-between bg-[#11131a] px-3 py-2 rounded border border-[#232734]">
              <div class="flex items-center gap-2 truncate">
                ${iconSvg('terminal', 'w-4 h-4 text-[#7a8194] shrink-0')}
                <span class="font-mono gw-type-body-sm font-semibold text-[#f0eae1] truncate">${esc(textModelDisplay)}</span>
              </div>
              ${renderAssetsTextModelBadge(hasTextModel)}
            </div>
          </div>

          <div class="lg:col-span-7 bg-[#07080c] p-2.5 rounded-lg border border-[#191c26] shadow-[inset_0_2px_5px_rgba(0,0,0,0.85)] flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
            <div class="flex flex-col gap-1.5 flex-1 min-w-0">
              <div class="flex items-center justify-between">
                <span class="font-mono gw-type-body-sm text-[#857d6d]">图片模型 (卡片生图 / LATENT DIFFUSION)</span>
                <span class="font-mono gw-type-body-sm text-amber-300" data-gw-degradation="not_integrated" title="未读取任何真实随机种子">未读取种子</span>
              </div>
              <div class="relative flex items-center justify-between bg-[#11131a] px-3 py-2 rounded border border-[#232734] hover:border-primary/40 transition-all cursor-pointer">
                <div class="flex items-center gap-2 truncate flex-1 min-w-0 pointer-events-none">
                  ${iconSvg('view_in_ar', 'w-4 h-4 text-primary shrink-0')}
                  <span class="font-mono gw-type-body-md font-bold text-[#f5efe5] truncate">${esc(imgModelDisplay)}</span>
                </div>
                <select class="absolute inset-0 opacity-0 cursor-pointer w-full h-full z-10" data-stage-model="asset_image" aria-label="选择图片模型">
                  ${imgModelOptions}
                </select>
                ${iconSvg('expand_more', 'w-4 h-4 text-[#6e7587] shrink-0 pointer-events-none')}
              </div>
            </div>

            <div class="flex items-center gap-2 pt-2 sm:pt-0 shrink-0">
              <button class="hw-btn flex items-center gap-1.5 cursor-pointer" type="button" data-assets-refresh data-pipeline-id="${esc(pipeline.pipeline_id)}" ${extracting ? 'disabled' : ''}>
                ${iconSvg('refresh', `w-3.5 h-3.5 ${extracting ? 'animate-spin' : ''}`)}
                <span class="font-mono gw-type-body-md font-bold">${extracting ? '提取中...' : '重新提取'}</span>
              </button>
              <button class="hw-btn hw-btn-gold flex items-center gap-1.5 cursor-pointer" type="button" data-stage-retry="assets" data-pipeline-id="${esc(pipeline.pipeline_id)}">
                ${iconSvg('bolt', 'w-4 h-4 text-current')}
                <span class="font-mono gw-type-body-md font-bold">重新执行</span>
              </button>
            </div>
          </div>
        </div>
      </section>${extractionBanner}

      <!-- CONTROL DECK: 分类过滤胶囊带 -->
      <div class="flex flex-wrap items-center justify-between gap-4 px-1">
        <div class="flex flex-col gap-0.5">
          <div class="flex items-center gap-2.5">
            <h2 class="font-display gw-type-headline-sm font-medium text-[#f4eee4]">${totalCount ? `${totalCount} 项设定资产` : '剧本资产尚未提取'}</h2>
            <span class="px-2 py-0.5 rounded bg-[#13161f] text-[#827a6c] font-mono gw-type-body-sm border border-[#212634]">AUTO-PARSED</span>
          </div>
          <p class="gw-type-body-sm text-[#9c9484]">文本模型提取角色骨架、场景构筑和关键道具设定档案；图片模型负责渲染视觉锚定卡片。</p>
        </div>
        ${totalCount ? assetGroupFilter(pipeline, data) : ''}
      </div>

      <!-- SLIDER RACK: 资产卡片横向滑轨机架 -->
      <div class="relative w-full">
        <div class="absolute left-0 top-0 bottom-0 w-6 bg-gradient-to-r from-[#090a0d] to-transparent pointer-events-none z-10"></div>
        <div class="absolute right-0 top-0 bottom-0 w-8 bg-gradient-to-l from-[#090a0d] to-transparent pointer-events-none z-10"></div>
        
        ${totalCount ? (visibleAssets.length ? `
          <div class="w-full flex gap-4 overflow-x-auto pb-4 pt-1 px-1 scroll-smooth" id="cardsSliderRack">
            ${visibleAssets.map((item, idx) => assetCard(item, pipeline, idx)).join('')}
          </div>
        ` : `
          <div class="w-full py-16 flex flex-col items-center justify-center gap-3 bg-[#0a0c10] rounded-xl border border-white/5 text-neutral-400">
            ${iconSvg('inbox', 'w-8 h-8 text-neutral-600')}
            <span class="font-mono gw-type-body-md">当前分组暂无资产</span>
          </div>
        `) : `
          <div class="w-full py-16 px-6 bg-[#0b0d12] rounded-xl border border-[#1f232e] shadow-[0_12px_28px_rgba(0,0,0,0.8)] flex flex-col items-center justify-center text-center gap-4 relative">
            <span class="milled-screw absolute top-3 left-3"></span>
            <span class="milled-screw absolute top-3 right-3"></span>
            <div class="w-14 h-14 rounded-full bg-[#141720] border border-primary/30 flex items-center justify-center shadow-[0_0_16px_rgba(223,195,132,0.2)]">
              ${iconSvg('auto_fix_high', 'w-7 h-7 text-primary')}
            </div>
            <div class="flex flex-col gap-1">
              <h3 class="font-display gw-type-headline-sm font-medium text-[#f2ede4]">从已确认剧本提取资产</h3>
              <p class="gw-type-body-sm text-[#9c9484] max-w-md">${esc(s2MetaText)}</p><p class="gw-type-body-sm text-[#9c9484] max-w-md">点击“重新提取”或“根据剧本提取资产”，按角色 → 场景 → 道具串行提取并落库到后端 S3。</p>
            </div>
            <button class="hw-btn hw-btn-gold flex items-center gap-2 cursor-pointer" type="button" data-assets-refresh data-pipeline-id="${esc(pipeline.pipeline_id)}">
              ${iconSvg('play_arrow', 'w-4 h-4 text-current')}
              <span>根据剧本提取资产</span>
            </button>
          </div>
        `}
      </div>

      <!-- FOOTER DOCK: 机械平移滑轨 (TRACK NAV) + 核心温度 + 香槟金批量大按键 -->
      <footer class="w-full bg-[#0b0d12] rounded-xl border border-[#1f232e] p-3.5 shadow-[0_10px_26px_rgba(0,0,0,0.85),inset_0_1px_1px_rgba(255,255,255,0.06)] flex flex-col md:flex-row items-center justify-between gap-4 mt-auto">
        <div class="flex-1 w-full flex items-center gap-3">
          <div class="flex items-center gap-1.5 text-[#857e6f]">
            ${iconSvg('tune', 'w-4 h-4 text-[#857e6f]')}
            <span class="font-mono gw-type-body-smr font-bold">TRACK NAV</span>
          </div>
          <div class="relative flex-1 h-3 bg-[#050608] rounded-full p-0.5 border border-[#1a1d27] shadow-[inset_0_2px_4px_rgba(0,0,0,0.95)] cursor-pointer" id="hardwareTrack" title="点击或拖动滑块平移卡片机架">
            <div class="h-full bg-gradient-to-r from-primary/30 to-primary rounded-full w-1/4 shadow-[0_0_8px_#dfc384]" id="trackFilament"></div>
            <div class="absolute top-1/2 -translate-y-1/2 left-[25%] -translate-x-1/2 w-8 h-5 rounded bg-[#181c26] border border-[#313749] shadow-[0_2px_6px_rgba(0,0,0,0.8),inset_0_1px_1px_rgba(255,255,255,0.25)] flex items-center justify-center cursor-grab active:cursor-grabbing hover:scale-105 transition-transform" id="trackThumb">
              <div class="w-3 h-0.5 bg-primary rounded-full shadow-[0_0_4px_#dfc384]"></div>
            </div>
          </div>
          <span class="font-mono gw-type-body-sm text-[#736c5e]">BAY POS: 01-${String(Math.min(visibleAssets.length, 6)).padStart(2, '0')} / ${String(totalCount).padStart(2, '0')}</span>
        </div>

        <div class="flex items-center gap-3 w-full md:w-auto justify-end">
          <div class="hidden sm:flex items-center gap-2 bg-[#050608] px-3 py-1.5 rounded-lg border border-[#191c26] shadow-[inset_0_2px_4px_rgba(0,0,0,0.85)]">
            ${iconSvg('thermostat', 'w-4 h-4 text-[#ffb689]')}
            <span class="font-mono gw-type-body-sm text-[#736c5f]">CORE TEMP</span>
            <span class="font-mono gw-type-body-sm text-[#ffb689] font-bold">58°C OPTIMAL</span>
          </div>

          <button class="hw-btn flex items-center gap-1.5 cursor-pointer" type="button" data-goto-step="script" title="返回剧本生成">
            ${iconSvg('arrow_back', 'w-3.5 h-3.5 text-[#8b909f]')}
            <span>上一步：剧本</span>
          </button>

          <button class="hw-btn hw-btn-gold flex items-center gap-2 cursor-pointer" type="button" data-batch-generate-assets data-pipeline-id="${esc(pipeline.pipeline_id)}">
            ${iconSvg('playlist_play', 'w-4 h-4 text-current')}
            <span class="font-body">${pendingCount > 0 ? `批量生成剩余 ${pendingCount} 项资产` : '已全部生成完毕'}</span>
          </button>

          <button class="hw-btn flex items-center gap-1.5 cursor-pointer group" type="button" data-goto-step="video" title="确认资产并进入分镜脚本">
            <span>下一步：分镜</span>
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

      <input id="asset-upload-input" type="file" accept="image/*" hidden>
    </section>`;
  }


    return {
      assetCard,
      assetGroupFilter,
      assetsMarkup,
      batchGenerateAssets,
      bindAssetTrackSync
    };
  };
})();
