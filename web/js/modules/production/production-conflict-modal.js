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

  mods.conflictModal = function (ctx) {
    const { state } = ctx;
    const applyUpdatedStage = (...a) => ctx.applyUpdatedStage(...a);
    const backboneHelper = (...a) => ctx.backboneHelper(...a);
    const clearStageDraft = (...a) => ctx.clearStageDraft(...a);
    const ensureBackboneStages = (...a) => ctx.ensureBackboneStages(...a);
    const getActiveBackboneStage = (...a) => ctx.getActiveBackboneStage(...a);
    const getStageDraft = (...a) => ctx.getStageDraft(...a);
    const isStageDirty = (...a) => ctx.isStageDirty(...a);
    const renderStageEditor = (...a) => ctx.renderStageEditor(...a);
    const renderStageRail = (...a) => ctx.renderStageRail(...a);
    const requestJson = (...a) => ctx.requestJson(...a);
    const setStageDraft = (...a) => ctx.setStageDraft(...a);
    const stageDraftKey = (...a) => ctx.stageDraftKey(...a);
    const syncActiveStageFlags = (...a) => ctx.syncActiveStageFlags(...a);

  function isValidConflictReturnFocus(el) {
    if (!el || typeof el.focus !== 'function') return false;
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'BODY' || tag === 'HTML') return false;
    if (el.isConnected === false || el.hidden || el.disabled) return false;
    const modal = document.getElementById('stageConflictModal');
    if (modal && typeof modal.contains === 'function' && modal.contains(el)) return false;
    return true;
  }

  function captureConflictTrigger(fallbackEl = null) {
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (isValidConflictReturnFocus(active)) return active;
    if (fallbackEl && typeof fallbackEl.focus === 'function') {
      const tag = String(fallbackEl.tagName || '').toUpperCase();
      if (tag !== 'BODY' && tag !== 'HTML') return fallbackEl;
    }
    return document.getElementById('stageSaveBtn') || document.getElementById('stageContentEditor') || null;
  }

  function resolveConflictReturnFocus(preferred) {
    if (isValidConflictReturnFocus(preferred)) return preferred;
    const saveBtn = document.getElementById('stageSaveBtn');
    if (isValidConflictReturnFocus(saveBtn)) return saveBtn;
    const editor = document.getElementById('stageContentEditor');
    if (isValidConflictReturnFocus(editor)) return editor;
    return null;
  }

  function closeConflictModal() {
    const modal = document.getElementById('stageConflictModal');
    if (modal) {
      modal.hidden = true;
      if (modal.style) modal.style.display = 'none';
    }
    if (typeof state.conflictDismissUnreg === 'function') {
      try { state.conflictDismissUnreg(); } catch (_) {}
      state.conflictDismissUnreg = null;
    }
    const focusTarget = resolveConflictReturnFocus(state.conflictReturnFocus);
    state.conflictReturnFocus = null;
    if (focusTarget) {
      try { focusTarget.focus({ preventScroll: true }); } catch (_) {
        try { focusTarget.focus(); } catch (__) {}
      }
      if (
        typeof document !== 'undefined' &&
        document.activeElement !== focusTarget &&
        typeof requestAnimationFrame === 'function'
      ) {
        requestAnimationFrame(() => {
          if (isValidConflictReturnFocus(focusTarget)) {
            try { focusTarget.focus({ preventScroll: true }); } catch (_) {
              try { focusTarget.focus(); } catch (__) {}
            }
          }
        });
      }
    }
  }

  function openConflictModal({ stageCode, localDraft, serverVersion, serverContent, serverStage, returnFocus }) {
    state.conflictState = {
      stageCode,
      localDraft: String(localDraft ?? ''),
      serverVersion: Number(serverVersion) || 1,
      serverContent: String(serverContent ?? ''),
      serverStage: serverStage || null
    };
    const triggerEl = (
      returnFocus &&
      typeof returnFocus.focus === 'function' &&
      String(returnFocus.tagName || '').toUpperCase() !== 'BODY' &&
      String(returnFocus.tagName || '').toUpperCase() !== 'HTML'
    )
      ? returnFocus
      : captureConflictTrigger();
    state.conflictReturnFocus = triggerEl;

    const modal = document.getElementById('stageConflictModal');
    const localEl = document.getElementById('conflictLocalDraft');
    const verEl = document.getElementById('conflictServerVersion');
    const serverEl = document.getElementById('conflictServerContent');
    if (localEl) localEl.textContent = state.conflictState.localDraft;
    if (verEl) verEl.textContent = `v${state.conflictState.serverVersion}`;
    if (serverEl) serverEl.textContent = state.conflictState.serverContent;

    if (typeof state.conflictDismissUnreg === 'function') {
      try { state.conflictDismissUnreg(); } catch (_) {}
      state.conflictDismissUnreg = null;
    }
    const fd = typeof window !== 'undefined' && window.FloatingDismissal?.register ? window.FloatingDismissal : null;
    if (fd && modal) {
      const unreg = fd.register(modal, {
        surface: 'stage-conflict',
        kind: 'modal',
        content: '#stageConflictDialog',
        trigger: triggerEl || '#stageSaveBtn',
        dismiss: 'outside',
        escape: 'close-only',
        isOpen: () => Boolean(modal && !modal.hidden),
        close: () => {
          if (modal && !modal.hidden) closeConflictModal();
        }
      });
      state.conflictDismissUnreg = typeof unreg === 'function' ? unreg : null;
    } else {
      const onKeyDown = ev => {
        if (ev.key === 'Escape') {
          ev.preventDefault?.();
          closeConflictModal();
        }
      };
      const onBackdropClick = ev => {
        if (ev.target === modal) closeConflictModal();
      };
      document.addEventListener?.('keydown', onKeyDown);
      modal?.addEventListener?.('click', onBackdropClick);
      state.conflictDismissUnreg = () => {
        document.removeEventListener?.('keydown', onKeyDown);
        modal?.removeEventListener?.('click', onBackdropClick);
      };
    }

    if (modal) {
      modal.hidden = false;
      if (modal.style) modal.style.display = 'flex';
    }

    const closeBtn = document.getElementById('conflictKeepDraftBtn') || document.getElementById('stageConflictCloseBtn');
    if (closeBtn && typeof closeBtn.focus === 'function') {
      try { closeBtn.focus(); } catch (_) {}
    }
  }

  async function handleStageVersionConflict(stageCode, localDraft, error, options = {}) {
    const helper = backboneHelper();
    const targetPipelineId = options.pipelineId || state.pipelineId;
    setStageDraft(stageCode, { text: localDraft, dirty: true }, targetPipelineId);
    let serverStage = error?.payload?.detail?.current_stage || error?.payload?.stage || null;
    let serverVersion = Number(error?.payload?.detail?.current_version || error?.payload?.detail?.actual_version || serverStage?.version || 0);
    if ((!serverStage || !serverVersion) && targetPipelineId) {
      try {
        const latest = await requestJson(`/api/episode-pipelines/${encodeURIComponent(targetPipelineId)}`);
        const latestPipeline = latest?.pipeline || latest;
        if (latestPipeline) {
          const latestStages = helper.extractBackboneStages(latestPipeline);
          serverStage = latestStages.find(s => s.stage_code === stageCode) || serverStage;
          serverVersion = Number(serverStage?.version || serverVersion || 1);
        }
      } catch (_) {}
    }
    const isStillCurrent =
      state.pipelineId === targetPipelineId &&
      state.activeStageCode === stageCode &&
      (options.reqSeq === undefined || options.reqSeq === state.stageRequestSeq);
    if (!isStillCurrent) {
      renderStageRail();
      return;
    }
    const serverContent = serverStage ? helper.extractStageText(serverStage) : '';
    const statusEl = document.getElementById('stageSaveStatus');
    if (statusEl) {
      statusEl.textContent = `版本冲突 (409)：服务端已更新至 v${serverVersion || '?'}，本地草稿已保留`;
    }
    // 保留本地输入不丢失
    renderStageEditor({ preserveLocalDraft: true });
    openConflictModal({
      stageCode,
      localDraft,
      serverVersion: serverVersion || (Number(getActiveBackboneStage()?.version || 1) + 1),
      serverContent,
      serverStage,
      returnFocus: options.returnFocus
    });
  }

  async function resolveConflict(action) {
    const conflict = state.conflictState;
    if (!conflict) {
      closeConflictModal();
      return null;
    }
    const { stageCode, localDraft, serverVersion, serverStage } = conflict;
    const stages = ensureBackboneStages();
    const idx = stages.findIndex(s => s.stage_code === stageCode);

    if (action === 'accept_server') {
      if (idx >= 0 && serverStage) {
        stages[idx] = { ...stages[idx], ...serverStage, stage_code: stageCode, version: serverVersion };
      } else if (idx >= 0) {
        stages[idx] = { ...stages[idx], version: serverVersion, current_content: { text: conflict.serverContent } };
      }
      clearStageDraft(stageCode);
      state.conflictState = null;
      closeConflictModal();
      renderStageRail();
      renderStageEditor({ preserveLocalDraft: false });
      return stages[idx] || null;
    }

    if (idx >= 0) {
      stages[idx] = { ...stages[idx], version: serverVersion };
    }
    state.conflictState = null;
    closeConflictModal();
    renderStageRail();

    if (action === 'force_resave') {
      return await saveCurrentStage({ text: localDraft, expectedVersion: serverVersion });
    }

    // keep_draft: 刷新本地版本号并保留编辑器草稿，待用户继续编辑或再次点击保存
    setStageDraft(stageCode, { text: localDraft, dirty: true });
    renderStageEditor({ preserveLocalDraft: true });
    const statusEl = document.getElementById('stageSaveStatus');
    if (statusEl) statusEl.textContent = `已同步至最新版本 v${serverVersion}，本地草稿已保留`;
    return stages[idx] || null;
  }

  async function saveCurrentStage(options = {}) {
    if (!state.pipelineId || state.episodesError) return null;
    const stage = getActiveBackboneStage();
    if (!stage) return null;
    const pipelineId = state.pipelineId;
    const stageCode = stage.stage_code;
    const writeKey = stageDraftKey(stageCode, pipelineId);
    if (state.stageSavingMap[writeKey]) return null;
    const reqSeq = state.stageRequestSeq;

    const editor = document.getElementById('stageContentEditor');
    const summaryInput = document.getElementById('stageEditSummary');
    const returnFocus = options.returnFocus || captureConflictTrigger(document.getElementById('stageSaveBtn') || editor);
    const text = options.text !== undefined ? String(options.text) : String(editor?.value ?? '');
    const summary = options.summary !== undefined ? String(options.summary) : String(summaryInput?.value ?? '').trim();
    const expectedVersion = Number.isFinite(Number(options.expectedVersion))
      ? Number(options.expectedVersion)
      : (Number(stage.version) || 1);
    const sentRevision = getStageDraft(stageCode, pipelineId)?.revision || 0;

    state.stageSavingMap[writeKey] = true;
    syncActiveStageFlags();
    const statusEl = document.getElementById('stageSaveStatus');
    if (statusEl) statusEl.textContent = `正在保存 ${stageCode} (v${expectedVersion})…`;
    renderStageEditor({ preserveLocalDraft: true });

    try {
      const payload = await requestJson(
        `/api/episode-pipelines/${encodeURIComponent(pipelineId)}/stages/${encodeURIComponent(stageCode)}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            content: { ...(stage.current_content || {}), text },
            expected_version: expectedVersion,
            summary: summary || `手动更新 ${stageCode}`
          })
        }
      );
      const latestRevision = getStageDraft(stageCode, pipelineId)?.revision || 0;
      if (latestRevision === sentRevision) {
        clearStageDraft(stageCode, pipelineId);
      }
      const isStillCurrent =
        state.pipelineId === pipelineId &&
        state.activeStageCode === stageCode &&
        state.stageRequestSeq === reqSeq;
      if (isStillCurrent && summaryInput) summaryInput.value = '';
      if (state.pipelineId === pipelineId) state.orchLastError = '';
      applyUpdatedStage(
        payload?.stage || { ...stage, version: expectedVersion + 1, current_content: { ...(stage.current_content || {}), text } },
        payload?.pipeline || null,
        { targetStageCode: stageCode, reqSeq, pipelineId, preserveLocalDraft: isStageDirty(stageCode, pipelineId) }
      );
      if (isStillCurrent && statusEl) {
        const updated = getActiveBackboneStage();
        statusEl.textContent = `已保存 ${stageCode} · v${updated?.version || expectedVersion + 1}`;
      }
      return payload?.stage || ensureBackboneStages().find(s => s.stage_code === stageCode) || null;
    } catch (error) {
      const isStillCurrent =
        state.pipelineId === pipelineId &&
        state.activeStageCode === stageCode &&
        state.stageRequestSeq === reqSeq;
      if (error?.status === 409 || error?.code === 'VERSION_CONFLICT') {
        await handleStageVersionConflict(stageCode, text, error, { reqSeq, pipelineId, returnFocus });
        return null;
      }
      if (isStillCurrent && statusEl) statusEl.textContent = `保存失败：${error?.code || error?.message || 'REQUEST_FAILED'}`;
      return null;
    } finally {
      delete state.stageSavingMap[writeKey];
      syncActiveStageFlags();
      if (state.pipelineId === pipelineId && state.activeStageCode === stageCode && state.stageRequestSeq === reqSeq) {
        renderStageEditor({ preserveLocalDraft: isStageDirty(stageCode, pipelineId), preserveSaveStatus: true });
      }
    }
  }

  async function adoptStageDraft(draftId) {
    if (!state.pipelineId || !draftId) return null;
    const stage = getActiveBackboneStage();
    if (!stage) return null;
    const pipelineId = state.pipelineId;
    const stageCode = stage.stage_code;
    const writeKey = stageDraftKey(stageCode, pipelineId);
    if (state.stageSavingMap[writeKey]) return null;
    const reqSeq = state.stageRequestSeq;
    const sentRevision = getStageDraft(stageCode, pipelineId)?.revision || 0;
    const localTextAtSend = String(document.getElementById('stageContentEditor')?.value ?? '');

    state.stageSavingMap[writeKey] = true;
    syncActiveStageFlags();
    renderStageEditor({ preserveLocalDraft: true });
    try {
      const payload = await requestJson(
        `/api/episode-pipelines/${encodeURIComponent(pipelineId)}/stages/${encodeURIComponent(stageCode)}/drafts/${encodeURIComponent(draftId)}/adopt`,
        {
          method: 'POST',
          body: JSON.stringify({ expected_version: Number(stage.version) || 1 })
        }
      );
      const latestRevision = getStageDraft(stageCode, pipelineId)?.revision || 0;
      if (latestRevision === sentRevision) {
        clearStageDraft(stageCode, pipelineId);
      }
      const isStillCurrent =
        state.pipelineId === pipelineId &&
        state.activeStageCode === stageCode &&
        state.stageRequestSeq === reqSeq;
      applyUpdatedStage(payload?.stage, payload?.pipeline || null, {
        targetStageCode: stageCode,
        reqSeq,
        pipelineId,
        preserveLocalDraft: isStageDirty(stageCode, pipelineId)
      });
      const statusEl = document.getElementById('stageSaveStatus');
      if (isStillCurrent && statusEl) {
        statusEl.textContent = `已采纳草稿 ${draftId} · ${stageCode} v${getActiveBackboneStage()?.version || ''}`;
      }
      return payload?.stage || ensureBackboneStages().find(s => s.stage_code === stageCode) || null;
    } catch (error) {
      const isStillCurrent =
        state.pipelineId === pipelineId &&
        state.activeStageCode === stageCode &&
        state.stageRequestSeq === reqSeq;
      if (error?.status === 409 || error?.code === 'VERSION_CONFLICT') {
        await handleStageVersionConflict(stageCode, localTextAtSend, error, { reqSeq, pipelineId });
        return null;
      }
      const statusEl = document.getElementById('stageSaveStatus');
      if (isStillCurrent && statusEl) statusEl.textContent = `采纳草稿失败：${error?.code || error?.message || 'ADOPT_FAILED'}`;
      return null;
    } finally {
      delete state.stageSavingMap[writeKey];
      syncActiveStageFlags();
      if (state.pipelineId === pipelineId && state.activeStageCode === stageCode && state.stageRequestSeq === reqSeq) {
        renderStageEditor({ preserveLocalDraft: isStageDirty(stageCode, pipelineId), preserveSaveStatus: true });
      }
    }
  }

  async function exportCurrentStage(format = 'markdown') {
    if (state.stageSaving || !state.pipelineId) return null;
    const stage = getActiveBackboneStage();
    if (!stage) return null;
    state.stageSaving = true;
    renderStageEditor({ preserveLocalDraft: true, preserveSaveStatus: true });
    const statusEl = document.getElementById('stageSaveStatus');
    try {
      const payload = await requestJson(
        `/api/episode-pipelines/${encodeURIComponent(state.pipelineId)}/stages/${encodeURIComponent(stage.stage_code)}/export`,
        {
          method: 'POST',
          body: JSON.stringify({ format })
        }
      );
      if (statusEl) {
        const bucket = payload?.export?.bucket || payload?.bucket || '默认分桶';
        statusEl.textContent = `已导出 ${stage.stage_code} 至 ${bucket}`;
      }
      return payload;
    } catch (error) {
      if (statusEl) statusEl.textContent = `导出失败：${error?.code || error?.message || 'EXPORT_FAILED'}`;
      return null;
    } finally {
      state.stageSaving = false;
      renderStageEditor({ preserveLocalDraft: state.stageDirty, preserveSaveStatus: true });
    }
  }


    return {
      adoptStageDraft,
      captureConflictTrigger,
      closeConflictModal,
      exportCurrentStage,
      handleStageVersionConflict,
      isValidConflictReturnFocus,
      openConflictModal,
      resolveConflict,
      resolveConflictReturnFocus,
      saveCurrentStage
    };
  };
})();
