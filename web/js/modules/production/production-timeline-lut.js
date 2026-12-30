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

  mods.timelineLut = function (ctx) {
    const { state } = ctx;
    const esc = (...a) => ctx.esc(...a);
    const flattenTimelineManifest = (...a) => ctx.flattenTimelineManifest(...a);
    const requestJson = (...a) => ctx.requestJson(...a);

  function clampLutIntensity(value, fallback = 1) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    const clamped = Math.min(1, Math.max(0, parsed));
    return Math.round(clamped * 1e6) / 1e6;
  }

  function setTimelineLutStatus(message, kind = '') {
    state.lutStatusText = String(message || '');
    const statusEl = document.getElementById('timelineLutStatus');
    if (!statusEl) return;
    statusEl.textContent = state.lutStatusText;
    if (kind) {
      statusEl.setAttribute('data-gw-degradation', kind);
    } else {
      statusEl.removeAttribute('data-gw-degradation');
    }
  }

  function setTimelineLutLegacyNotice(message = '') {
    state.lutLegacyWarning = String(message || '');
    const noticeEl = document.getElementById('timelineLutLegacyNotice');
    if (!noticeEl) return;
    if (state.lutLegacyWarning) {
      noticeEl.textContent = state.lutLegacyWarning;
      noticeEl.classList?.remove('hidden');
      noticeEl.setAttribute('data-legacy-lut', 'true');
    } else {
      noticeEl.textContent = '';
      noticeEl.classList?.add('hidden');
      noticeEl.removeAttribute('data-legacy-lut');
    }
  }

  function updateTimelineLutIntensity(value) {
    const normalized = clampLutIntensity(value, 1);
    const slider = document.getElementById('timelineLutIntensity');
    if (slider) slider.value = String(normalized);
    const readout = document.getElementById('timelineLutIntensityValue');
    if (readout) readout.textContent = normalized.toFixed(2);
    return normalized;
  }

  function lutOptionLabel(asset) {
    if (!asset || typeof asset !== 'object') return '';
    return String(
      asset.metadata?.lut?.title
      || asset.title
      || asset.name
      || asset.asset_id
      || asset.id
      || ''
    ).trim();
  }

  function renderTimelineLutOptions(selectedAssetId = '') {
    const selectEl = document.getElementById('timelineLutSelect');
    if (!selectEl) return;
    const options = ['<option value="">不使用 LUT</option>'];
    const knownIds = new Set();
    for (const asset of state.lutAssets) {
      const id = String(asset?.asset_id || asset?.id || '').trim();
      if (!id || knownIds.has(id)) continue;
      knownIds.add(id);
      const label = lutOptionLabel(asset) || id;
      options.push(`<option value="${esc(id)}">${esc(label)}</option>`);
    }
    if (selectedAssetId && !knownIds.has(selectedAssetId)) {
      options.push(`<option value="${esc(selectedAssetId)}">已绑定但资产不可用 (${esc(selectedAssetId)})</option>`);
    }
    selectEl.innerHTML = options.join('');
    selectEl.value = selectedAssetId || '';
  }

  function renderTimelineLutPanel() {
    const rawLut = state.currentShot?.overrides?.lut;
    if (typeof rawLut === 'string' && rawLut.trim()) {
      // 旧版裸字符串只读兼容：显式提示用户重新选择已登记 LUT 资产或清除，避免无感知保存报 400。
      renderTimelineLutOptions('');
      updateTimelineLutIntensity(1);
      setTimelineLutLegacyNotice('旧版未登记 LUT，请重新选择已登记资产或清除');
      setTimelineLutStatus(`旧版未登记 LUT (${rawLut.trim()})`, 'degraded');
      return;
    }
    setTimelineLutLegacyNotice('');
    if (rawLut && typeof rawLut === 'object' && String(rawLut.lut_asset_id || '').trim()) {
      const lutAssetId = String(rawLut.lut_asset_id).trim();
      const intensity = updateTimelineLutIntensity(rawLut.intensity ?? 1);
      renderTimelineLutOptions(lutAssetId);
      const matched = state.lutAssets.find(item => String(item?.asset_id || item?.id || '').trim() === lutAssetId);
      if (matched) {
        setTimelineLutStatus(`已应用 · ${lutOptionLabel(matched)} (${intensity.toFixed(2)})`);
      } else if (state.lutAssetsLoaded) {
        setTimelineLutStatus(`已绑定但资产不可用 (${lutAssetId})`, 'degraded');
      } else {
        setTimelineLutStatus(`已应用 · ${lutAssetId} (${intensity.toFixed(2)})`);
      }
      return;
    }
    renderTimelineLutOptions('');
    updateTimelineLutIntensity(1);
    setTimelineLutStatus('未应用 LUT');
  }

  async function loadLutAssets() {
    try {
      const payload = await requestJson('/api/asset-registry/assets?kind=lut&limit=200&view=card');
      const rawAssets = Array.isArray(payload?.assets) ? payload.assets : [];
      state.lutAssets = rawAssets.filter(item => !item?.kind || String(item.kind).toLowerCase() === 'lut');
      state.lutAssetsLoaded = true;
      renderTimelineLutPanel();
      return state.lutAssets;
    } catch (_) {
      state.lutAssets = [];
      state.lutAssetsLoaded = false;
      renderTimelineLutPanel();
      return [];
    }
  }

  async function persistTimelineClipLut(lutAssetId, intensity = 1) {
    const pipelineId = String(state.pipelineId || '').trim();
    const manifest = state.timelineManifest;
    const shotId = String(state.currentShot?.shot_id || state.currentShot?.id || '').trim();
    if (!pipelineId || !manifest || !Array.isArray(manifest.tracks) || !shotId) {
      setTimelineLutStatus('时间线未接入，无法保存 LUT', 'not_integrated');
      return null;
    }
    const tracks = JSON.parse(JSON.stringify(manifest.tracks));
    const clip = tracks
      .flatMap(track => (Array.isArray(track?.clips) ? track.clips : []))
      .find(item => String(item?.shot_id || '') === shotId);
    if (!clip) {
      setTimelineLutStatus('时间线中未找到当前镜头片段', 'not_integrated');
      return null;
    }
    const nextOverrides = clip.overrides && typeof clip.overrides === 'object' ? { ...clip.overrides } : {};
    const cleanId = lutAssetId ? String(lutAssetId).trim() : '';
    if (cleanId) {
      nextOverrides.lut = {
        lut_asset_id: cleanId,
        intensity: clampLutIntensity(intensity, 1)
      };
    } else {
      delete nextOverrides.lut;
    }
    clip.overrides = nextOverrides;

    const applyBtn = document.getElementById('timelineLutApplyBtn');
    const clearBtn = document.getElementById('timelineLutClearBtn');
    state.lutBusy = true;
    if (applyBtn) applyBtn.disabled = true;
    if (clearBtn) clearBtn.disabled = true;
    setTimelineLutStatus(cleanId ? '正在写入 LUT…' : '正在清除 LUT…');
    try {
      const expectedVersion = Number(manifest.version || 1);
      const result = await requestJson(`/api/episode-pipelines/${encodeURIComponent(pipelineId)}/timeline-manifest`, {
        method: 'PUT',
        body: JSON.stringify({
          expected_version: expectedVersion,
          manifest_id: manifest.manifest_id,
          project_id: manifest.project_id || state.projectId,
          tracks,
          metadata: manifest.metadata && typeof manifest.metadata === 'object' ? manifest.metadata : {}
        })
      });
      const updatedManifest = result?.timeline_manifest || result?.manifest || result;
      state.timelineManifest = updatedManifest;
      state.timelineClips = flattenTimelineManifest(updatedManifest);
      const updatedClip = state.timelineClips.find(item => item.shot_id === shotId);
      state.currentShot.overrides = updatedClip?.overrides
        ? { ...updatedClip.overrides }
        : { ...nextOverrides };
      renderTimelineLutPanel();
      return updatedManifest;
    } catch (error) {
      if (error?.status === 409 || error?.code === 'VERSION_CONFLICT') {
        setTimelineLutStatus('时间线版本冲突，请刷新后重试', 'conflict');
      } else {
        setTimelineLutStatus(error?.message || 'LUT 保存失败', 'service_unavailable');
      }
      return null;
    } finally {
      state.lutBusy = false;
      if (applyBtn) applyBtn.disabled = false;
      if (clearBtn) clearBtn.disabled = false;
    }
  }

  async function applyTimelineClipLut(lutAssetIdArg, intensityArg) {
    const selectEl = document.getElementById('timelineLutSelect');
    const sliderEl = document.getElementById('timelineLutIntensity');
    const lutAssetId = lutAssetIdArg !== undefined
      ? String(lutAssetIdArg || '').trim()
      : String(selectEl?.value || '').trim();
    const intensity = intensityArg !== undefined ? intensityArg : (sliderEl?.value ?? 1);
    if (!lutAssetId) {
      return clearTimelineClipLut();
    }
    return persistTimelineClipLut(lutAssetId, intensity);
  }

  async function clearTimelineClipLut() {
    return persistTimelineClipLut(null, 1);
  }


    return {
      applyTimelineClipLut,
      clampLutIntensity,
      clearTimelineClipLut,
      loadLutAssets,
      lutOptionLabel,
      persistTimelineClipLut,
      renderTimelineLutOptions,
      renderTimelineLutPanel,
      setTimelineLutLegacyNotice,
      setTimelineLutStatus,
      updateTimelineLutIntensity
    };
  };
})();
