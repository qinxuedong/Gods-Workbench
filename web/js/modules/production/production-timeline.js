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

  mods.timeline = function (ctx) {
    const { state } = ctx;
    const bindCurrentShot = (...a) => ctx.bindCurrentShot(...a);
    const isProjectContextReady = (...a) => ctx.isProjectContextReady(...a);
    const loadLutAssets = (...a) => ctx.loadLutAssets(...a);
    const renderS5S6Panels = (...a) => ctx.renderS5S6Panels(...a);
    const renderShots = (...a) => ctx.renderShots(...a);
    const requestJson = (...a) => ctx.requestJson(...a);

  function setTimelinePlaybackStatus(text, kind = '') {
    const status = document.getElementById('timelinePlaybackStatus');
    if (!status) return;
    status.textContent = String(text || '');
    if (kind) status.setAttribute('data-gw-degradation', kind);
    else status.removeAttribute('data-gw-degradation');
    status.setAttribute('data-animatic-state', state.timelinePlaying ? 'playing' : (kind || 'ready'));
    const playButton = document.getElementById('timelinePlayToggle');
    if (playButton) {
      playButton.setAttribute('aria-pressed', String(Boolean(state.timelinePlaying)));
      playButton.setAttribute('data-animatic-state', state.timelinePlaying ? 'playing' : 'ready');
    }
    updateAnimaticFader();
  }

  function updateAnimaticFader() {
    const fader = document.getElementById('animaticStageFader');
    if (!fader) return;
    const total = state.timelineClips.length;
    const index = state.activeTimelineIndex < 0 ? 0 : state.activeTimelineIndex;
    const percent = total > 1 ? Math.min(100, Math.max(0, (index / (total - 1)) * 100)) : 0;
    const glow = fader.querySelector?.('.hw-fader-glow-bar');
    const thumb = fader.querySelector?.('.hw-fader-thumb-3d');
    if (glow) glow.style.width = `${percent}%`;
    if (thumb) thumb.style.left = `${percent}%`;
    fader.setAttribute('data-animatic-progress', String(percent));
    if (state.currentShot?.shot_id) fader.setAttribute('data-animatic-active-shot', state.currentShot.shot_id);
  }

  function timelineSeconds(value, fallback = 1) {
    if (typeof value === 'string') {
      const match = value.trim().match(/^([0-9]+(?:\.[0-9]+)?)(ms|s|sec|secs|seconds)?$/i);
      if (match) value = match[2]?.toLowerCase() === 'ms' ? Number(match[1]) / 1000 : match[1];
    }
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : fallback;
  }

  function timelineOffsetSeconds(value) {
    if (typeof value === 'string') {
      const match = value.trim().match(/^([0-9]+(?:\.[0-9]+)?)(ms|s|sec|secs|seconds)?$/i);
      if (match) value = match[2]?.toLowerCase() === 'ms' ? Number(match[1]) / 1000 : match[1];
    }
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : 0;
  }

  function timelineClipSource(clip) {
    const overrides = clip?.overrides && typeof clip.overrides === 'object' ? clip.overrides : {};
    const raw = String(overrides.src || clip?.src || clip?.image_url || clip?.imageUrl || '').trim();
    return raw;
  }

  function timelineExplicitAudioSource(clip) {
    const overrides = clip?.overrides && typeof clip.overrides === 'object' ? clip.overrides : {};
    const audio = clip?.audio && typeof clip.audio === 'object' ? clip.audio : {};
    const raw = clip?.audio_url || clip?.audioUrl || clip?.dialogue_audio_url || clip?.dialogueAudioUrl
      || audio.url || audio.src || (typeof clip?.audio === 'string' ? clip.audio : '')
      || overrides.audio_url || overrides.audioUrl || overrides.audio_src
      || clip?.source?.audio_url || clip?.source?.audioUrl
      || (typeof clip?.source === 'string' ? clip.source : '') || '';
    return String(raw || '').trim();
  }

  function timelineAudioSource(clip) {
    const overrides = clip?.overrides && typeof clip.overrides === 'object' ? clip.overrides : {};
    return timelineExplicitAudioSource(clip)
      || String(overrides.src || clip?.src || clip?.source?.source_url || '').trim();
  }

  function timelineTrackKind(track) {
    return String(track?.kind || track?.type || track?.track_type || '').trim().toLowerCase();
  }

  function isAudioTimelineTrack(track) {
    return ['audio', 'dialogue', 'voice', 'sound', 'sfx'].includes(timelineTrackKind(track));
  }

  function timelineTrackSource(track) {
    const audio = track?.audio && typeof track.audio === 'object' ? track.audio : {};
    return String(track?.audio_url || track?.audioUrl || track?.dialogue_audio_url || track?.dialogueAudioUrl
      || audio.url || audio.src || track?.src || track?.url || '').trim();
  }

  function timelineManifestTracks(manifest) {
    const tracks = Array.isArray(manifest?.tracks) ? manifest.tracks : [];
    const audioTracks = Array.isArray(manifest?.audio_tracks)
      ? manifest.audio_tracks
      : (Array.isArray(manifest?.audioTracks) ? manifest.audioTracks : []);
    return [...tracks, ...audioTracks];
  }

  function buildAssetPreviewUrl(assetId) {
    const aid = String(assetId || '').trim();
    if (!aid) return '';
    const params = new URLSearchParams();
    params.set('asset_id', aid);
    if (state.projectId) params.set('project_id', state.projectId);
    return `/api/media-preview?${params.toString()}`;
  }

  function findS4ShotMeta(shotId, assetId = '') {
    const sid = String(shotId || '').trim();
    const aid = String(assetId || '').trim();
    if (!sid && !aid) return {};
    const s4Stage = (state.backboneStages || []).find(s => String(s?.stage_code || '').toUpperCase() === 'S4') || null;
    let list = [];
    const content = s4Stage?.current_content;
    if (content && typeof content === 'object') {
      list = Array.isArray(content.shots) ? content.shots
        : (Array.isArray(content.storyboard) ? content.storyboard : []);
    } else if (typeof content === 'string' && content.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(content);
        list = Array.isArray(parsed?.shots) ? parsed.shots : [];
      } catch (_) {}
    }
    const candidates = [...list, ...(state.shotList || [])];
    const match = candidates.find(item => {
      if (!item || typeof item !== 'object') return false;
      const itemSid = String(item.shot_id || item.id || item.code || '').trim();
      if (sid && itemSid === sid) return true;
      const itemAid = String(item.visual_asset_id || item.asset_id || '').trim();
      return Boolean(!sid && aid && itemAid === aid);
    }) || (aid ? candidates.find(item => {
      if (!item || typeof item !== 'object') return false;
      const itemAid = String(item.visual_asset_id || item.asset_id || '').trim();
      return itemAid === aid;
    }) : null);
    if (!match || typeof match !== 'object') return {};
    return {
      canvas_id: String(match.canvas_id || '').trim(),
      entity_id: String(match.entity_id || '').trim(),
      image_url: String(match.image_url || match.imageUrl || match.img || match.media_url || '').trim(),
      name: String(match.name || match.title || '').trim(),
      prompt: String(match.prompt || '').trim(),
      episode_id: String(match.episode_id || '').trim()
    };
  }

  function enrichTimelineClipWithS4Meta(clip) {
    if (!clip || typeof clip !== 'object') return clip;
    const s4Meta = findS4ShotMeta(clip.shot_id || clip.id, clip.asset_id);
    const canvasId = String(clip.canvas_id || s4Meta.canvas_id || state.pipeline?.canvas_id || '').trim();
    const entityId = String(clip.entity_id || s4Meta.entity_id || '').trim();
    const imageUrl = String(clip.imageUrl || clip.img || s4Meta.image_url || buildAssetPreviewUrl(clip.asset_id)).trim();
    return {
      ...clip,
      canvas_id: canvasId,
      entity_id: entityId,
      imageUrl,
      img: imageUrl
    };
  }

  function normalizeTimelineClip(raw, trackIndex = 0, clipIndex = 0) {
    if (!raw || typeof raw !== 'object') return null;
    const shotId = String(raw.shot_id || raw.id || '').trim();
    const assetId = String(raw.asset_id || '').trim();
    if (!shotId || !assetId) return null;
    const sourceShot = state.shotList.find(item => item.id === shotId || item.shot_id === shotId) || {};
    const s4Meta = findS4ShotMeta(shotId, assetId);
    const overrides = raw.overrides && typeof raw.overrides === 'object' ? { ...raw.overrides } : {};
    const duration = timelineSeconds(raw.duration ?? raw.target_duration
      ?? (raw.duration_ms == null ? undefined : Number(raw.duration_ms) / 1000));
    const at = timelineOffsetSeconds(raw.at ?? raw.start ?? raw.start_time
      ?? (raw.at_ms == null ? undefined : Number(raw.at_ms) / 1000));
    const imageUrl = timelineClipSource(raw) || sourceShot.imageUrl || sourceShot.img || s4Meta.image_url || buildAssetPreviewUrl(assetId);
    const canvasId = String(raw.canvas_id || sourceShot.canvas_id || s4Meta.canvas_id || state.pipeline?.canvas_id || '').trim();
    const entityId = String(raw.entity_id || sourceShot.entity_id || s4Meta.entity_id || '').trim();
    const camera = String(overrides.camera || raw.camera || sourceShot.camera || sourceShot.shotType || sourceShot.type || '').trim();
    const movement = String(overrides.movement || raw.movement || sourceShot.movement || '').trim();
    return {
      ...sourceShot,
      ...raw,
      id: shotId,
      shot_id: shotId,
      asset_id: assetId,
      canvas_id: canvasId,
      entity_id: entityId,
      imageUrl,
      img: imageUrl,
      code: String(sourceShot.code || raw.code || shotId).trim(),
      name: String(sourceShot.name || raw.name || s4Meta.name || shotId).trim(),
      type: String(sourceShot.type || raw.type || camera || '镜头').trim(),
      shotType: camera,
      camera,
      movement,
      duration,
      at,
      audio_url: timelineExplicitAudioSource(raw),
      overrides,
      timeline_track_index: trackIndex,
      timeline_clip_index: clipIndex,
      status: 'timeline'
    };
  }

  function normalizeTimelineAudioClip(raw, trackIndex = 0, clipIndex = 0) {
    if (!raw || typeof raw !== 'object') return null;
    const shotId = String(raw.shot_id || raw.id || '').trim();
    const source = timelineAudioSource(raw);
    if (!source) return null;
    return {
      ...raw,
      id: shotId,
      shot_id: shotId,
      asset_id: String(raw.asset_id || raw.audio_asset_id || '').trim(),
      audio_url: source,
      at: timelineOffsetSeconds(raw.at ?? raw.start ?? raw.start_time
        ?? (raw.at_ms == null ? undefined : Number(raw.at_ms) / 1000)),
      duration: timelineSeconds(raw.duration ?? raw.target_duration
        ?? (raw.duration_ms == null ? undefined : Number(raw.duration_ms) / 1000)),
      timeline_track_index: trackIndex,
      timeline_clip_index: clipIndex,
      status: 'timeline_audio'
    };
  }

  function flattenTimelineManifest(manifest) {
    const tracks = timelineManifestTracks(manifest);
    return tracks.flatMap((track, trackIndex) => {
      if (isAudioTimelineTrack(track)) return [];
      const clips = Array.isArray(track?.clips) ? track.clips : [];
      return clips.map((clip, clipIndex) => normalizeTimelineClip(clip, trackIndex, clipIndex)).filter(Boolean);
    }).sort((left, right) => left.at - right.at || left.timeline_track_index - right.timeline_track_index || left.timeline_clip_index - right.timeline_clip_index);
  }

  function flattenTimelineAudio(manifest) {
    const tracks = timelineManifestTracks(manifest);
    const clips = tracks.flatMap((track, trackIndex) => {
      const rawClips = Array.isArray(track?.clips) ? track.clips : [];
      const trackSource = timelineTrackSource(track);
      return rawClips
        .filter(clip => isAudioTimelineTrack(track)
          || Boolean(timelineExplicitAudioSource(clip)))
        .map((clip, clipIndex) => normalizeTimelineAudioClip(
          trackSource && !timelineExplicitAudioSource(clip) ? { ...clip, audio_url: trackSource } : clip,
          trackIndex,
          clipIndex
        ))
        .filter(Boolean);
    });
    return clips.sort((left, right) => left.at - right.at || left.timeline_track_index - right.timeline_track_index || left.timeline_clip_index - right.timeline_clip_index);
  }

  function manifestAudioSource(manifest) {
    const audio = manifest?.audio && typeof manifest.audio === 'object' ? manifest.audio : {};
    const declared = String(manifest?.audio_url || manifest?.audioUrl || manifest?.dialogue_audio_url || manifest?.dialogueAudioUrl
      || audio.url || audio.src || '').trim();
    if (declared) return declared;
    const tracks = timelineManifestTracks(manifest);
    const audioTrack = tracks.find(isAudioTimelineTrack);
    return timelineTrackSource(audioTrack);
  }

  function timelineAudioElement() {
    return document.getElementById('animaticAudioTrack');
  }

  function setTimelineAudioSource(source, currentTime = 0) {
    const audio = timelineAudioElement();
    if (!audio) return null;
    const normalized = String(source || '').trim();
    if (!normalized) {
      audio.pause?.();
      audio.removeAttribute?.('src');
      audio.src = '';
      audio.currentTime = 0;
      return audio;
    }
    if (audio.src !== normalized && audio.getAttribute?.('src') !== normalized) {
      audio.src = normalized;
      audio.setAttribute?.('src', normalized);
      audio.load?.();
    }
    try { audio.currentTime = Math.max(0, Number(currentTime) || 0); } catch (_) { /* 浏览器尚未加载媒体时忽略定位 */ }
    audio.setAttribute?.('data-animatic-source', normalized);
    return audio;
  }

  function timelineAudioForClip(clip) {
    if (!clip) return null;
    return state.timelineAudioClips.find(item => item.shot_id && item.shot_id === clip.shot_id)
      || state.timelineAudioClips.find(item => item.at <= clip.at && item.at + item.duration > clip.at)
      || null;
  }

  function syncTimelineAudio(index, { autoplay = false } = {}) {
    const audio = timelineAudioElement();
    if (!audio) return null;
    const clip = state.timelineClips[index];
    if (!clip) {
      audio.pause?.();
      return null;
    }
    const audioClip = timelineAudioForClip(clip);
    const source = state.timelineAudioSource || audioClip?.audio_url || clip.audio_url || '';
    if (!source) {
      audio.pause?.();
      audio.removeAttribute?.('data-animatic-source');
      audio.setAttribute?.('data-gw-degradation', 'not_integrated');
      return null;
    }
    const offset = state.timelineAudioSource ? clip.at : Math.max(0, Number(clip.at) - Number(audioClip?.at || 0));
    setTimelineAudioSource(source, offset);
    audio.removeAttribute?.('data-gw-degradation');
    audio.setAttribute?.('data-animatic-shot', clip.shot_id);
    if (autoplay && typeof audio.play === 'function') {
      const playResult = audio.play();
      if (playResult && typeof playResult.catch === 'function') {
        playResult.catch(() => setTimelinePlaybackStatus('点击“连续播放”启用对白音频', 'blocked'));
      }
    }
    return audioClip || { audio_url: source, at: offset };
  }

  function applyTimelineClip(index, { render = true } = {}) {
    const clip = state.timelineClips[index];
    if (!clip) return null;
    state.activeTimelineIndex = index;
    state.activeShotId = clip.shot_id;
    state.activeSceneId = clip.scene_id || state.activeSceneId;
    bindCurrentShot({
      ...clip,
      id: clip.shot_id,
      shot_id: clip.shot_id,
      name: clip.name || clip.shot_id,
      imageUrl: clip.imageUrl || timelineClipSource(clip),
      img: clip.imageUrl || timelineClipSource(clip),
      focal: clip.focal || 50,
      prompt: clip.prompt || '',
      camera: clip.camera,
      movement: clip.movement,
      duration: clip.duration,
      overrides: clip.overrides
    });
    syncTimelineAudio(index, { autoplay: state.timelinePlaying });
    updateAnimaticFader();
    if (render) renderShots();
    return state.currentShot;
  }

  async function loadTimelineManifest(pipelineId = state.pipelineId) {
    const targetPid = String(pipelineId || '').trim();
    const reqSeq = ++state.timelineManifestReqSeq;
    stopTimeline();
    state.timelineManifest = null;
    state.timelineClips = [];
    state.timelineAudioClips = [];
    state.timelineAudioSource = '';
    state.activeTimelineIndex = -1;
    setTimelinePlaybackStatus('读取时间线…');
    if (!targetPid) {
      if (isProjectContextReady()) {
        setTimelinePlaybackStatus('尚无时间线片段');
      } else {
        setTimelinePlaybackStatus('时间线未接入', 'not_integrated');
      }
      renderShots();
      renderS5S6Panels();
      return null;
    }
    try {
      const payload = await requestJson(`/api/episode-pipelines/${encodeURIComponent(targetPid)}/timeline-manifest`);
      if (reqSeq !== state.timelineManifestReqSeq || String(state.pipelineId || '').trim() !== targetPid) {
        return null;
      }
      const manifest = payload?.timeline_manifest || payload?.manifest || payload;
      const clips = flattenTimelineManifest(manifest);
      if (!manifest || !clips.length) {
        setTimelinePlaybackStatus('在 S4 完成分镜设计后自动生成场次与镜头');
        renderShots();
        renderS5S6Panels();
        return null;
      }
      state.timelineManifest = manifest;
      state.timelineClips = clips;
      state.timelineAudioClips = flattenTimelineAudio(manifest);
      state.timelineAudioSource = manifestAudioSource(manifest);
      if (!state.timelineAudioSource && state.timelineAudioClips.length === 1 && !state.timelineAudioClips[0].shot_id) {
        state.timelineAudioSource = state.timelineAudioClips[0].audio_url;
      }
      state.activeTimelineIndex = 0;
      applyTimelineClip(0, { render: false });
      setTimelinePlaybackStatus(`已载入 ${clips.length} 镜`);
      renderShots();
      renderS5S6Panels();
      if (!state.lutAssetsLoaded) {
        loadLutAssets().catch(() => {});
      }
      return manifest;
    } catch (error) {
      if (reqSeq !== state.timelineManifestReqSeq || String(state.pipelineId || '').trim() !== targetPid) {
        return null;
      }
      state.timelineManifest = null;
      state.timelineClips = [];
      state.timelineAudioClips = [];
      state.timelineAudioSource = '';
      state.activeTimelineIndex = -1;
      if (isProjectContextReady()) {
        setTimelinePlaybackStatus('在 S4 完成分镜设计后自动生成场次与镜头');
      } else {
        setTimelinePlaybackStatus('时间线未接入', 'not_integrated');
      }
      renderShots();
      renderS5S6Panels();
      return null;
    }
  }

  function scheduleTimelineAdvance() {
    if (!state.timelinePlaying || !state.timelineClips.length) return;
    if (state.timelineTimer) window.clearTimeout?.(state.timelineTimer);
    const current = state.timelineClips[state.activeTimelineIndex] || state.timelineClips[0];
    const delay = timelineSeconds(current?.duration) * 1000;
    state.timelineTimer = window.setTimeout(function timelineAdvance() {
      state.timelineTimer = null;
      if (!state.timelinePlaying) return;
      if (state.activeTimelineIndex >= state.timelineClips.length - 1) {
        state.timelinePlaying = false;
        syncTimelineAudio(state.activeTimelineIndex, { autoplay: false });
        timelineAudioElement()?.pause?.();
        setTimelinePlaybackStatus(`播放完成 · ${state.timelineClips.length} 镜`);
        return;
      }
      applyTimelineClip(state.activeTimelineIndex + 1);
      setTimelinePlaybackStatus(`连播中 · ${state.activeTimelineIndex + 1}/${state.timelineClips.length}`);
      scheduleTimelineAdvance();
    }, delay);
  }

  function playTimeline() {
    if (!state.timelineClips.length) {
      setTimelinePlaybackStatus('时间线未接入', 'not_integrated');
      return null;
    }
    if (state.activeTimelineIndex < 0 || state.activeTimelineIndex >= state.timelineClips.length) {
      applyTimelineClip(0);
    }
    state.timelinePlaying = true;
    syncTimelineAudio(state.activeTimelineIndex, { autoplay: true });
    setTimelinePlaybackStatus(`连播中 · ${state.activeTimelineIndex + 1}/${state.timelineClips.length}`);
    scheduleTimelineAdvance();
    return state.timelineClips[state.activeTimelineIndex];
  }

  function stopTimeline() {
    if (state.timelineTimer) window.clearTimeout?.(state.timelineTimer);
    state.timelineTimer = null;
    state.timelinePlaying = false;
    const audio = timelineAudioElement();
    if (audio) {
      audio.pause?.();
      try { audio.currentTime = 0; } catch (_) { /* 浏览器尚未加载媒体时忽略复位 */ }
    }
    if (state.timelineClips.length && state.activeTimelineIndex >= 0) {
      setTimelinePlaybackStatus(`已载入 ${state.timelineClips.length} 镜`);
    }
    return null;
  }

  function selectTimelineClip(index) {
    return Promise.resolve(applyTimelineClip(Number(index)));
  }


    return {
      applyTimelineClip,
      buildAssetPreviewUrl,
      enrichTimelineClipWithS4Meta,
      findS4ShotMeta,
      flattenTimelineAudio,
      flattenTimelineManifest,
      isAudioTimelineTrack,
      loadTimelineManifest,
      manifestAudioSource,
      normalizeTimelineAudioClip,
      normalizeTimelineClip,
      playTimeline,
      scheduleTimelineAdvance,
      selectTimelineClip,
      setTimelineAudioSource,
      setTimelinePlaybackStatus,
      stopTimeline,
      syncTimelineAudio,
      timelineAudioElement,
      timelineAudioForClip,
      timelineAudioSource,
      timelineClipSource,
      timelineExplicitAudioSource,
      timelineManifestTracks,
      timelineOffsetSeconds,
      timelineSeconds,
      timelineTrackKind,
      timelineTrackSource,
      updateAnimaticFader
    };
  };
})();
