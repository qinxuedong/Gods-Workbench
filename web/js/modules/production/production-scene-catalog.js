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
  const mods = (internal.productionModules = internal.productionModules || {});

  mods.sceneCatalog = function (ctx) {
    const { state } = ctx;
    const bindPipelineContext = (...a) => ctx.bindPipelineContext(...a);
    const blockProductionAction = (...a) => ctx.blockProductionAction(...a);
    const episodesLoadErrorMarkup = (...a) => ctx.episodesLoadErrorMarkup(...a);
    const esc = (...a) => ctx.esc(...a);
    const hasEpisodesLoadError = (...a) => ctx.hasEpisodesLoadError(...a);
    const initRouting = (...a) => ctx.initRouting(...a);
    const isGenerationAlive = (...a) => ctx.isGenerationAlive(...a);
    const isProductionPageMounted = (...a) => ctx.isProductionPageMounted(...a);
    const isProjectContextReady = (...a) => ctx.isProjectContextReady(...a);
    const loadReviewForCurrentShot = (...a) => ctx.loadReviewForCurrentShot(...a);
    const loadShotDetail = (...a) => ctx.loadShotDetail(...a);
    const nextActionForReview = (...a) => ctx.nextActionForReview(...a);
    const normalizeEpisode = (...a) => ctx.normalizeEpisode(...a);
    const normalizeShot = (...a) => ctx.normalizeShot(...a);
    const notIntegratedMarkup = (...a) => ctx.notIntegratedMarkup(...a);
    const openEpisode = (...a) => ctx.openEpisode(...a);
    const openInCanvas = (...a) => ctx.openInCanvas(...a);
    const renderContextBus = (...a) => ctx.renderContextBus(...a);
    const renderEmptyShotsGuidance = (...a) => ctx.renderEmptyShotsGuidance(...a);
    const renderEpisodesLoadErrorState = (...a) => ctx.renderEpisodesLoadErrorState(...a);
    const renderL0Overview = (...a) => ctx.renderL0Overview(...a);
    const renderReviewPanel = (...a) => ctx.renderReviewPanel(...a);
    const renderTimelineLutPanel = (...a) => ctx.renderTimelineLutPanel(...a);
    const resetReviewState = (...a) => ctx.resetReviewState(...a);
    const selectTimelineClip = (...a) => ctx.selectTimelineClip(...a);
    const setShotStatusDotActive = (...a) => ctx.setShotStatusDotActive(...a);
    const syncEpisodeControls = (...a) => ctx.syncEpisodeControls(...a);
    const timelineExplicitAudioSource = (...a) => ctx.timelineExplicitAudioSource(...a);
    const timelineSeconds = (...a) => ctx.timelineSeconds(...a);
    const updateNavLinks = (...a) => ctx.updateNavLinks(...a);

  function renderSceneCatalog() {
    syncEpisodeControls();
    const listContainer = document.getElementById('sceneCatalogList');
    const tagEl = document.getElementById('catalogEpisodeTag');
    if (!listContainer) return;
    const episodePills = document.getElementById('catalogEpisodePills');
    if (episodePills) {
      if (state.episodes.length) {
        episodePills.innerHTML = state.episodes.map(episode => `
            <button type="button" class="hw-btn btn-size-sm ${episode.id === state.activeEpisodeId ? 'engaged' : ''} font-mono cursor-pointer ep-pill-btn" data-production-episode="${esc(episode.id)}" aria-pressed="${episode.id === state.activeEpisodeId}" onclick="WorkbenchProduction.selectEpisodeTab('${esc(episode.id)}', this)">${esc(episode.code)}</button>
          `).join('');
      } else if (isProjectContextReady()) {
        const list = Array.isArray(state.projectPipelines) ? state.projectPipelines : [];
        episodePills.innerHTML = list.length
          ? list.map((item, idx) => {
              const pid = String(item?.pipeline_id || item?.id || '').trim();
              const code = `EP${String(idx + 1).padStart(2, '0')}`;
              const isSelected = pid === state.pipelineId;
              return `<button type="button" class="hw-btn btn-size-sm ${isSelected ? 'engaged' : ''} font-mono cursor-pointer ep-pill-btn" data-production-pipeline-pill="${esc(pid)}" aria-pressed="${isSelected}" onclick="WorkbenchProduction.openEpisode('${esc(pid)}', state.activeViewMode || 'S5')">${esc(code)}</button>`;
            }).join('')
          : '<span class="gw-type-body-sm font-mono" style="color: var(--text-muted, rgb(148 163 184));">暂无分集</span>';
      } else if (hasEpisodesLoadError()) {
        episodePills.innerHTML = '<span class="gw-type-body-sm font-mono text-amber-300" data-gw-degradation="error">分集列表读取失败，请重试加载</span>';
      } else {
        episodePills.innerHTML = notIntegratedMarkup('剧集数据未接入');
      }
    }
    if (!state.currentEpisode) {
      if (isProjectContextReady()) {
        if (tagEl) tagEl.textContent = state.pipelineId ? '0 镜' : '暂无分集';
        listContainer.innerHTML = '<div class="p-3 gw-type-body-sm font-mono" style="color: var(--text-muted, rgb(148 163 184));">在 S4 完成分镜设计后自动生成场次与镜头</div>';
      } else if (hasEpisodesLoadError()) {
        if (tagEl) tagEl.textContent = '读取失败';
        listContainer.innerHTML = episodesLoadErrorMarkup('场次与镜头读取失败');
      } else {
        if (tagEl) tagEl.textContent = '未接入';
        listContainer.innerHTML = notIntegratedMarkup('场次与镜头数据未接入');
      }
      window.lucide?.createIcons();
      return;
    }
    const focused = listContainer.contains(document.activeElement) ? document.activeElement : null;
    const focusShot = focused?.dataset.productionCatalogShot;
    const focusScene = focused?.dataset.productionCatalogScene;

    if (tagEl) {
      const epShotCount = Number(state.currentEpisode.totalShots);
      tagEl.textContent = `${state.currentEpisode.code} · ` +
        (Number.isFinite(epShotCount) && state.currentEpisode.totalShots !== null
          ? `${epShotCount} 镜`
          : '镜头数未接入');
    }

    const scenes = state.currentEpisode.scenes || [];
    if (scenes.length === 0) {
      listContainer.innerHTML = `
        <div class="bay-inset p-4 text-center text-slate-500 font-mono gw-type-body-sm rounded-xl">
          <i data-lucide="layers" class="w-6 h-6 mx-auto mb-1.5 text-slate-600"></i>
          <div>本剧集暂未配置场次</div>
        </div>
      `;
      window.lucide?.createIcons();
      return;
    }

    listContainer.innerHTML = scenes.map(sc => {
      const isCurrent = sc.id === state.activeSceneId;
      const isExpanded = sc.expanded !== false;

      // 状态徽章颜色与样式
      let statusBadgeClass = 'bg-white/10 text-slate-400 border border-white/10';
      if (sc.statusColor === 'champagne' || isCurrent) {
        statusBadgeClass = 'bg-[#dfc384]/20 text-[#dfc384] border border-[#dfc384]/40 font-bold';
      } else if (sc.statusColor === 'emerald') {
        statusBadgeClass = 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30';
      } else if (sc.statusColor === 'cyan') {
        statusBadgeClass = 'bg-cyan-500/15 text-cyan-400 border border-cyan-500/30';
      }

      // 场次内部镜头条目
      let shotsHtml = '';
      if (isExpanded && sc.shots && sc.shots.length > 0) {
        shotsHtml = `
          <div class="mt-2.5 pt-2 border-t border-white/5 space-y-1.5">
            ${sc.shots.map(sh => {
              const isShotActive = sh.id === state.activeShotId;
              let badgeColor = 'bg-slate-800 text-slate-400 border-slate-700';
              if (sh.status === 'OK') badgeColor = 'bg-emerald-500/20 text-emerald-400 border-emerald-500/40';
              else if (sh.status === 'EDIT') badgeColor = 'bg-[#dfc384]/25 text-[#dfc384] border-[#dfc384]/50 font-bold';
              else if (sh.status === 'SYNC') badgeColor = 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40';
              else if (sh.status === 'WAIT') badgeColor = 'bg-slate-800 text-slate-500 border-slate-700';

              return `
                <div class="shot-row-item group flex items-center justify-between px-2 py-1.5 rounded-lg cursor-pointer transition ${isShotActive ? 'bg-[#dfc384]/15 border border-[#dfc384]/50 shadow-[0_0_8px_rgba(223,195,132,0.15)]' : 'bg-black/40 hover:bg-white/5 border border-white/5'}"
                     role="button" tabindex="0" data-production-catalog-shot="${esc(sh.id)}" aria-pressed="${isShotActive}" onkeydown="if(event.target===this&&(event.key==='Enter'||event.key===' ')){event.preventDefault();event.stopPropagation();this.click()}" onclick="event.stopPropagation(); WorkbenchProduction.selectCatalogShot('${sc.id}', '${sh.id}')">
                  <div class="flex items-center space-x-2 min-w-0">
                    <span class="gw-type-body-sm font-mono font-bold ${isShotActive ? 'text-[#dfc384]' : 'text-slate-400'} shrink-0">${esc(sh.code)}</span>
                    <span class="gw-type-body-sm text-slate-300 truncate">${esc(sh.type)} ${esc(sh.desc)}</span>
                  </div>
                  <span class="gw-type-body-sm font-mono px-1.5 py-0.5 rounded border shrink-0 ${badgeColor}">${esc(sh.status)}</span>
                </div>
              `;
            }).join('')}
          </div>
        `;
      }

      return `
        <!-- 场次卡片: ${sc.code} -->
        <div class="champagne-card p-2.5 transition relative cursor-pointer group ${isCurrent ? 'border-[#dfc384]/55 shadow-[0_0_12px_rgba(223,195,132,0.12)]' : 'border-white/5 hover:border-white/20'}"
             onclick="WorkbenchProduction.toggleSceneCard('${sc.id}')">
          <div class="flex items-start justify-between" role="button" tabindex="0" data-production-catalog-scene="${esc(sc.id)}" aria-pressed="${isCurrent}" aria-expanded="${isExpanded}" onkeydown="if(event.target===this&&(event.key==='Enter'||event.key===' ')){event.preventDefault();this.click()}">
            <div class="flex items-center space-x-1.5 min-w-0">
              <span class="gw-type-body-sm font-mono font-bold px-1.5 py-0.5 rounded bg-black/60 border border-white/10 text-slate-300 shrink-0">${esc(sc.code)}</span>
              <h4 class="gw-type-section text-slate-100 truncate">${esc(sc.name)}</h4>
            </div>
            <span class="gw-type-body-sm font-mono px-1.5 py-0.5 rounded shrink-0 ${statusBadgeClass}">${esc(sc.status)}</span>
          </div>

          <!-- 场次属性元数据 -->
          <div class="flex items-center space-x-3 mt-1.5 gw-type-body-sm font-mono text-slate-400">
            <span>${Number.isFinite(Number(sc.shotsCount)) && sc.shotsCount !== null && sc.shotsCount !== '' ? `${Number(sc.shotsCount)} 镜头` : '镜头数未接入'}</span>
            <span>·</span>
            <span>${(sc.duration === null || sc.duration === undefined || sc.duration === '') ? '时长未接入' : sc.duration}</span>
            <span>·</span>
            <span class="text-slate-300">${sc.tags || '常规场景'}</span>
          </div>

          <!-- 进度微型推子：真实渲染进度未接入，统一显式未接入（不画任何宽度） -->
          <div class="mt-2">
            <div class="hw-fader-track-horizontal w-full h-1">
              <div class="hw-fader-glow-bar" style="width: 0%;"></div>
            </div>
            <div class="gw-type-body-sm font-mono text-amber-300 mt-0.5" data-gw-degradation="not_integrated" title="本切片无真实场次渲染进度数据源">进度未接入</div>
          </div>

          ${shotsHtml}
        </div>
      `;
    }).join('');

    if (focusShot || focusScene) {
      [...listContainer.querySelectorAll('[data-production-catalog-shot], [data-production-catalog-scene]')]
        .find(button => focusShot ? button.dataset.productionCatalogShot === focusShot : button.dataset.productionCatalogScene === focusScene)?.focus();
    }
    window.lucide?.createIcons();
  }

  // 4. 切换场次卡片展开/激活
  function toggleSceneCard(scId) {
    if (!state.currentEpisode || !state.currentEpisode.scenes) return;
    state.currentEpisode.scenes.forEach(sc => {
      if (sc.id === scId) {
        sc.expanded = !sc.expanded;
        state.activeSceneId = sc.id;
        // 如果内部有镜头，默认激活其第一个
        if (sc.shots && sc.shots.length > 0) {
          selectCatalogShot(sc.id, sc.shots[0].id);
        }
      }
    });
    renderSceneCatalog();
  }

  // 5. 点击选中某个具体镜头，联动更新主视窗与右侧提示词/推子
  async function selectCatalogShot(scId, shId) {
    state.activeSceneId = scId;
    state.activeShotId = shId;

    let targetShot = null;
    let targetScene = null;

    if (state.currentEpisode && state.currentEpisode.scenes) {
      targetScene = state.currentEpisode.scenes.find(s => s.id === scId);
      if (targetScene && targetScene.shots) {
        targetShot = targetScene.shots.find(sh => sh.id === shId);
      }
    }

    if (targetShot) {
      bindCurrentShot({
        ...targetShot,
        id: targetShot.id,
        shot_id: targetShot.shot_id || targetShot.id,
        name: `${targetScene.code} · ${targetShot.code} ${targetShot.type} ${targetShot.desc}`,
        imageUrl: targetShot.imageUrl || targetShot.img || '',
        focal: targetShot.focal || 50,
        prompt: targetShot.prompt || ''
      });
    }

    renderSceneCatalog();
    if (targetShot) {
      await loadShotDetail(shId);
      await loadReviewForCurrentShot();
    }
    return state.currentShot;
  }

  // 6. 剧集分段标签切换 (EP01, EP02, EP03, EP04)
  function selectEpisodeTab(epId, btn) {
    if (!Array.isArray(state.episodes) || state.episodes.length === 0) return;
    state.activeEpisodeId = epId;
    const ep = state.episodes.find(e => e.id === epId) || state.episodes[0];
    state.currentEpisode = ep;

    if (btn && btn.parentElement) {
      btn.parentElement.querySelectorAll('button').forEach(b => {
        b.className = 'hw-btn btn-size-sm font-mono cursor-pointer ep-pill-btn';
        b.setAttribute('aria-pressed', 'false');
      });
      btn.className = 'hw-btn btn-size-sm engaged font-mono cursor-pointer ep-pill-btn';
      btn.setAttribute('aria-pressed', 'true');
    }

    if (ep.scenes && ep.scenes.length > 0) {
      state.activeSceneId = ep.scenes[0].id;
      if (ep.scenes[0].shots && ep.scenes[0].shots.length > 0) {
        selectCatalogShot(ep.scenes[0].id, ep.scenes[0].shots[0].id);
      }
    }

    renderSceneCatalog();
  }

  // 7. 监视器焦距元数据状态同步（仅同步真实镜头焦距按钮 aria-pressed，不做 CSS 假缩放）
  function setFocal(mm) {
    state.currentShot.focal = mm;
    document.querySelectorAll('[data-production-focal]').forEach(button => {
      const focalVal = Number(button.dataset.productionFocal ?? button.getAttribute('data-production-focal'));
      button.setAttribute('aria-pressed', String(focalVal === mm));
    });
  }

  // 8. 触发渲染生成
  // 当前页面只消费 T2 已登记的真实镜头；缺少工作流参数时明确阻塞，绝不显示演示进度。
  function triggerGenerate() {
    // 制片页的生成能力当前未接入真实 node_info_list，因此必须显式阻塞。
    const shot = state.currentShot || {};
    const errorCode = !state.pipelineId ? 'EPISODE_PIPELINE_NOT_FOUND'
      : (!shot.id ? 'SHOT_CONTEXT_NOT_FOUND' : (!shot.workflow_id ? 'WORKFLOW_CONTEXT_NOT_READY' : ''));
    if (errorCode) {
      state.currentShot = { ...shot, status: 'waiting', next_action: 'configure_executor', data_gaps: [errorCode] };
      resetReviewState('waiting', 'configure_executor', [errorCode]);
      renderReviewPanel();
      window.GWTopbarStatus?.announce?.(`镜头生成已阻塞：${errorCode}。未提交任务，也未伪造进度。`, { phase: 'done', tone: 'danger', durationMs: 5200 });
      return Promise.resolve(null);
    }
    // T2 的请求参数由工作流编辑器提供；制片页没有完整 node_info_list 时不猜测节点 schema。
    const message = '镜头生成参数未接入制片页：缺少真实 node_info_list，未提交任务，也未伪造进度。';
    state.currentShot = { ...shot, status: 'waiting', next_action: 'configure_executor', data_gaps: ['NODE_SCHEMA_REQUIRED'] };
    resetReviewState('waiting', 'configure_executor', ['NODE_SCHEMA_REQUIRED']);
    renderReviewPanel();
    window.GWTopbarStatus?.announce?.(message, { phase: 'done', tone: 'danger', durationMs: 5200 });
    return Promise.resolve(null);
  }

  // 9. 添加新场次：后端真实创建契约尚未接入，必须显式阻塞且保持本地状态不变。
  function addScene() {
    if (!state.currentEpisode) return blockProductionAction(
      'SCENE_CREATE_NOT_INTEGRATED',
      '场次创建尚未接入真实接口，未写入本地场次或镜头。'
    );
    return blockProductionAction(
      'SCENE_CREATE_NOT_INTEGRATED',
      '场次创建尚未接入真实接口，未写入本地场次或镜头。'
    );
  }

  function renderShots() {
    const track = document.getElementById('shotTrackList');
    if (!track) return;
    const displayShots = state.timelineClips.length ? state.timelineClips : state.shotList;
    if (!displayShots.length) {
      if (isProjectContextReady()) {
        track.innerHTML = '<div class="col-span-6 p-3 text-center gw-type-body-sm font-mono" style="color: var(--text-muted, rgb(148 163 184));">在 S4 完成分镜设计后自动生成场次与镜头</div>';
      } else if (hasEpisodesLoadError()) {
        track.innerHTML = `<div class="col-span-6">${episodesLoadErrorMarkup('镜头轨道读取失败')}</div>`;
      } else {
        track.innerHTML = notIntegratedMarkup('镜头数据未接入');
      }
      window.lucide?.createIcons();
      return;
    }

    track.innerHTML = displayShots.map((sh, index) => {
      const isTimeline = state.timelineClips.length > 0;
      const isActive = isTimeline ? index === state.activeTimelineIndex : sh.status === 'active';
      const camera = String(sh.camera || sh.shotType || sh.type || '').trim();
      const movement = String(sh.movement || '').trim();
      const label = [camera, movement].filter(Boolean).join(' · ');
      return `
        <div class="bay-inset p-1 rounded-lg cursor-pointer transition ${isActive ? 'border-2 border-[#dfc384]' : 'border border-white/5 hover:border-white/20'}"
             data-animatic-track="picture" data-timeline-index="${isTimeline ? index : ''}" data-timeline-active="${isActive}" aria-current="${isActive ? 'true' : 'false'}" onclick="${isTimeline ? `WorkbenchProduction.selectTimelineClip(${index})` : `WorkbenchProduction.selectShot('${esc(sh.id)}')`}">
          <div class="h-12 w-full rounded overflow-hidden mb-1 relative bg-black">
            ${sh.img ? `<img src="${esc(sh.img)}" class="w-full h-full object-cover" alt="${esc(sh.name || sh.id)}">` : '<div class="w-full h-full flex items-center justify-center text-slate-500">未接入</div>'}
            <span class="absolute bottom-0.5 right-0.5 gw-type-body-sm font-mono px-1 rounded bg-black/80 text-[#eddab3]">${esc(label || sh.type || '镜头')}</span>
          </div>
          <div class="flex items-center justify-between gw-type-body-sm font-mono">
            <span class="${isActive ? 'text-[#dfc384] font-bold' : 'text-slate-400'}">${esc(sh.code || sh.id)}</span>
            <span class="${sh.status === 'queued' ? 'text-amber-300' : 'text-slate-400'}"${sh.status === 'not_integrated' ? ' data-gw-degradation="not_integrated"' : ''}>${isTimeline ? `${timelineSeconds(sh.duration)}s` : (sh.status === 'queued' ? '排队' : (sh.status === 'not_integrated' ? '未接入' : esc(sh.status)))}</span>
          </div>
          <div class="mt-1 flex justify-end">
            <button type="button" class="gw-type-body-sm font-mono text-[#dfc384] hover:underline" data-canvas-refine-btn="S5" data-shot-id="${esc(sh.shot_id || sh.id)}" onclick="event.stopPropagation(); WorkbenchProduction.openInCanvas({ stageCode: 'S5', shotId: '${esc(sh.shot_id || sh.id)}', assetId: '${esc(sh.asset_id || '')}', canvasId: '${esc(sh.canvas_id || '')}' })">画布精修</button>
          </div>
        </div>
      `;
    }).join('');
  }

  function selectShot(shId) {
    if (state.timelineClips.length) {
      const index = state.timelineClips.findIndex(item => item.id === shId || item.shot_id === shId);
      if (index >= 0) return selectTimelineClip(index);
    }
    const target = state.shotList.find(item => item.id === shId);
    if (!target) return Promise.resolve(null);
    const sceneId = target.scene_id || state.activeSceneId;
    if (sceneId) return selectCatalogShot(sceneId, shId);
    bindCurrentShot(target);
    renderShots();
    return Promise.resolve(state.currentShot);
  }

  function selectEpisode(epId, el) {
    if (el && el.parentElement && el.parentElement.parentElement) {
      el.parentElement.parentElement.querySelectorAll('.tree-node-card').forEach(card => card.classList.remove('active'));
      el.classList.add('active');
    }
    selectEpisodeTab(epId);
  }

  function bindCurrentShot(shot) {
    if (!shot) return;
    state.currentShot = {
      id: shot.id || '',
      shot_id: shot.shot_id || shot.id || '',
      name: shot.name || '未命名镜头',
      imageUrl: shot.imageUrl || shot.img || '',
      focal: Number(shot.focal) || 50,
      prompt: shot.prompt || '',
      project_id: shot.project_id || state.projectId || '',
      entity_id: shot.entity_id || '',
      episode_id: shot.episode_id || state.activeEpisodeId || '',
      scene_id: shot.scene_id || state.activeSceneId || '',
      canvas_id: shot.canvas_id || '',
      job_id: shot.job_id || '',
      workflow_id: shot.workflow_id || '',
      target: shot.target || '',
      asset_id: shot.asset_id || '',
      version_id: shot.version_id || '',
      version: shot.version ?? null,
      media_type: shot.media_type || shot.previewType || '',
      camera: shot.camera || shot.shotType || shot.type || '',
      movement: shot.movement || shot.camera_movement || '',
      duration: shot.duration ?? null,
      at: shot.at ?? null,
      audio_url: timelineExplicitAudioSource(shot),
      overrides: shot.overrides && typeof shot.overrides === 'object' ? { ...shot.overrides } : {},
      status: String(shot.status || 'unknown').toLowerCase(),
      next_action: shot.next_action || nextActionForReview(String(shot.status || '').toLowerCase()),
      source: shot.source && typeof shot.source === 'object' ? { ...shot.source } : null,
      data_gaps: Array.isArray(shot.data_gaps) ? [...shot.data_gaps] : []
    };
    resetReviewState(state.currentShot.status, state.currentShot.next_action, state.currentShot.data_gaps);

    const titleEl = document.getElementById('currentShotTitle');
    if (titleEl) titleEl.textContent = state.currentShot.name;
    setShotStatusDotActive(Boolean(state.currentShot.id));

    const imgEl = document.getElementById('mainMonitorImage');
    if (imgEl) {
      if (state.currentShot.imageUrl) {
        imgEl.src = state.currentShot.imageUrl;
        imgEl.alt = state.currentShot.name;
        imgEl.style.display = 'block';
        imgEl.removeAttribute('data-gw-degradation');
        if (state.currentShot.asset_id) {
          imgEl.setAttribute('data-asset-id', state.currentShot.asset_id);
        } else {
          imgEl.removeAttribute('data-asset-id');
        }
        const monitorFrame = imgEl.parentElement;
        const emptyPlaceholder = monitorFrame?.querySelector?.('[data-production-empty-state]');
        if (emptyPlaceholder) {
          if (typeof emptyPlaceholder.remove === 'function') {
            emptyPlaceholder.remove();
          } else if (emptyPlaceholder.parentElement) {
            emptyPlaceholder.parentElement.removeChild(emptyPlaceholder);
          }
        }
      } else {
        imgEl.removeAttribute('src');
        imgEl.style.display = 'none';
        imgEl.setAttribute('data-gw-degradation', 'not_integrated');
        imgEl.alt = '镜头预览未接入';
        const monitorFrame = imgEl.parentElement;
        if (monitorFrame && !monitorFrame.querySelector('[data-production-empty-state]')) {
          monitorFrame.insertAdjacentHTML('beforeend', `<div data-production-empty-state>${notIntegratedMarkup('镜头预览未接入')}</div>`);
        }
      }
    }

    const promptInput = document.getElementById('shotPromptInput');
    if (promptInput) {
      promptInput.value = state.currentShot.prompt;
    }

    setFocal(state.currentShot.focal);
    renderTimelineLutPanel();
    renderReviewPanel();
  }

  function bindProductionContext(data) {
    if (!data) return;
    if (data.pipeline) {
      bindPipelineContext(data.pipeline);
    }
    if (data.project) {
      const proj = data.project;
      state.projectId = proj.project_id || proj.id || state.projectId;
      state.projectName = proj.name || state.projectName;
      if (state.projectId) localStorage.setItem('workspace_project_id', state.projectId);
      const title = document.getElementById('currentProjectDisplayTitle');
      if (title) {
        const cleanName = state.projectName.replace(/^《+|》+$/g, '').trim();
        title.textContent = `《${cleanName}》· 剧集制片`;
      }
      updateNavLinks(state.projectId);
    }
    if (Array.isArray(data.episodes)) {
      state.episodes = data.episodes.map(normalizeEpisode).filter(Boolean);
      state.currentEpisode = state.episodes[0] || null;
      state.activeEpisodeId = state.currentEpisode?.id || '';
      renderSceneCatalog();
      renderContextBus();
    }
    if (Array.isArray(data.shots)) {
      state.shotList = data.shots.map(item => normalizeShot(item)).filter(Boolean);
      renderShots();
    }
    if (data.currentShot) {
      bindCurrentShot(data.currentShot);
    }
    window.lucide?.createIcons();
  }

  async function reloadBus() {
    if (!isProductionPageMounted()) return false;
    const gen = state.lifecycleGen;
    const ok = await initRouting();
    if (!isGenerationAlive(gen)) return false;
    renderSceneCatalog();
    renderShots();
    if (hasEpisodesLoadError()) {
      renderEpisodesLoadErrorState();
      renderL0Overview();
    } else if (isProjectContextReady() && !state.shotList.length && !state.timelineClips.length) {
      renderEmptyShotsGuidance();
    }
    window.lucide?.createIcons();
    return ok;
  }


    return {
      addScene,
      bindCurrentShot,
      bindProductionContext,
      reloadBus,
      renderSceneCatalog,
      renderShots,
      selectCatalogShot,
      selectEpisode,
      selectEpisodeTab,
      selectShot,
      setFocal,
      toggleSceneCard,
      triggerGenerate
    };
  };
})();
