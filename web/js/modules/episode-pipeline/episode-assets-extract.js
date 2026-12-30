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

  mods.assetsExtract = function (ctx) {
    const { ASSET_CANCEL_PRESERVED_MSG, ASSET_EXTRACT_STEPS } = ctx;
    const backendScriptText = (...a) => ctx.backendScriptText(...a);
    const callTextAgent = (...a) => ctx.callTextAgent(...a);
    const classifyAsset = (...a) => ctx.classifyAsset(...a);
    const clearAssetPoll = (...a) => ctx.clearAssetPoll(...a);
    const completeStage = (...a) => ctx.completeStage(...a);
    const ensurePersistedPipeline = (...a) => ctx.ensurePersistedPipeline(...a);
    const findBackboneStage = (...a) => ctx.findBackboneStage(...a);
    const findStage = (...a) => ctx.findStage(...a);
    const invalidateAssetImageRuns = (...a) => ctx.invalidateAssetImageRuns(...a);
    const isVirtualPipeline = (...a) => ctx.isVirtualPipeline(...a);
    const localData = (...a) => ctx.localData(...a);
    const parseJson = (...a) => ctx.parseJson(...a);
    const pipelineFor = (...a) => ctx.pipelineFor(...a);
    const q = (...a) => ctx.q(...a);
    const render = (...a) => ctx.render(...a);
    const runEpisodeAssetGenerate = (...a) => ctx.runEpisodeAssetGenerate(...a);
    const saveStageContent = (...a) => ctx.saveStageContent(...a);
    const stageHasContentModel = (...a) => ctx.stageHasContentModel(...a);
    const startStageIfNeeded = (...a) => ctx.startStageIfNeeded(...a);
    const state = ctx.state;
    const toast = (...a) => ctx.toast(...a);
    const uniqueAssetId = (...a) => ctx.uniqueAssetId(...a);
    const updateInputData = (...a) => ctx.updateInputData(...a);

  function parseStrictExtractedAssets(rawText, defaultType) {
    const parsed = parseJson(rawText);
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('模型返回内容不是合法 JSON');
    }
    let list = Array.isArray(parsed) ? parsed : parsed.assets;
    if (!Array.isArray(list)) {
      list = Object.entries(parsed).flatMap(([type, values]) => Array.isArray(values) ? values.map(v => ({...(typeof v === 'object' && v ? v : {name: v}), type})) : []);
    }
    if (!Array.isArray(list)) {
      throw new Error('模型返回 JSON 缺少 assets 数组');
    }
    return list.map((item, idx) => {
      if (!item || typeof item !== 'object') return null;
      const name = String(item.name || item.title || item.character || item.scene || item.prop || '').trim();
      const prompt = String(item.prompt || item.description || '').trim();
      if (!name || !prompt) return null;
      const type = ['character', 'scene', 'prop', 'other'].includes(item.type) ? item.type : (defaultType || classifyAsset(name, idx));
      return {id: String(item.id || `asset-draft-${type}-${idx + 1}`), name: name.slice(0, 100), type, prompt, status: 'pending', preview: '', assetId: ''};
    }).filter(Boolean);
  }
  async function generateAssets(pipeline, externalSignal) {
    if (!pipeline) throw new Error('未找到剧集流水线');
    if (externalSignal?.aborted) {
      toast(ASSET_CANCEL_PRESERVED_MSG, false);
      return {cancelHandled: true};
    }
    if (state.assetExtraction && state.assetExtraction.pipelineId === pipeline.pipeline_id) {
      return;
    }
    state.assetExtractionError = '';
    invalidateAssetImageRuns();
    let capturedPipelineId = pipeline.pipeline_id;
    const thisGen = ++state.assetExtractionSeq;
    const controller = new AbortController();
    state.assetExtraction = {pipelineId: capturedPipelineId, gen: thisGen, controller, currentKind: ASSET_EXTRACT_STEPS[0].label, stepIndex: 1, totalSteps: ASSET_EXTRACT_STEPS.length};
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort();
      else if (typeof externalSignal.addEventListener === 'function') externalSignal.addEventListener('abort', () => controller.abort(), {once: true});
    }
    const signal = controller.signal;
    const isCurrent = () => !signal.aborted && state.assetExtraction?.gen === thisGen && state.selected?.pipeline_id === capturedPipelineId;
    let useBackboneS3 = stageHasContentModel(findBackboneStage(pipeline, 'S3'));
    let legacyStarted = false;
    render();
    try {
      if (isVirtualPipeline(pipeline)) {
        pipeline = await ensurePersistedPipeline(pipeline);
        capturedPipelineId = pipeline.pipeline_id;
        if (state.assetExtraction?.gen === thisGen) state.assetExtraction.pipelineId = capturedPipelineId;
        useBackboneS3 = stageHasContentModel(findBackboneStage(pipeline, 'S3'));
      }
      if (signal.aborted) {
        if (!state.assetRuns[capturedPipelineId]?.stopRequested) toast(ASSET_CANCEL_PRESERVED_MSG, false);
        return {cancelHandled: true};
      }
      if (!isCurrent()) return;

      const data = updateInputData(pipeline);
      let backendText = backendScriptText(pipeline);
      const localScript = String(q('[data-script-output]')?.value || data.scriptOutput || '').trim();
      const s2Before = findStage(pipeline, 'S2');
      let sourceScriptVersion = Number(s2Before?.version) || 1;

      // 提取输入统一取自后端已保存的 S2 剧本文本；若本地草稿未落库，先 CAS 保存并回读 S2 版本
      if (localScript && localScript !== backendText) {
        const savedS2 = await saveStageContent(pipeline, 'S2', {text: localScript}, {summary: '资产提取前同步 S2 剧本', signal, isCurrent});
        pipeline = savedS2.pipeline || pipelineFor(capturedPipelineId);
        sourceScriptVersion = Number(savedS2.version) || sourceScriptVersion;
        backendText = backendScriptText(pipeline) || (savedS2.locked ? localScript : '');
      }
      if (signal.aborted) {
        if (!state.assetRuns[capturedPipelineId]?.stopRequested) toast(ASSET_CANCEL_PRESERVED_MSG, false);
        return {cancelHandled: true};
      }
      if (!isCurrent()) return;
      const source = backendText || String(data.scriptDraft || pipeline.seed || '').trim();
      if (!source) throw new Error('请先完成剧本生成');

      if (!useBackboneS3) {
        const startRes = await startStageIfNeeded('assets', pipeline, {onAccepted: () => { legacyStarted = true; }});
        pipeline = startRes.pipeline;
      }
      const extracted = [];
      const failures = [];
      for (let i = 0; i < ASSET_EXTRACT_STEPS.length; i += 1) {
        const step = ASSET_EXTRACT_STEPS[i];
        if (!isCurrent()) {
          break;
        }
        state.assetExtraction.currentKind = step.label;
        state.assetExtraction.stepIndex = i + 1;
        render();
        try {
          const raw = await callTextAgent(
            pipeline,
            'assets',
            step.itemId,
            `从以下剧本中提取${step.label}，只返回 JSON，格式为 {"assets":[{"name":"","type":"${step.type}","prompt":""}]}。\n\n${source}`,
            'text',
            signal,
          );
          if (!isCurrent()) {
            break;
          }
          const items = parseStrictExtractedAssets(raw, step.type);
          if (!items.length) {
            failures.push({label: step.label, reason: '返回列表为空'});
          } else {
            extracted.push(...items);
          }
        } catch (stepErr) {
          if (signal.aborted || stepErr?.name === 'AbortError') {
            break;
          }
          failures.push({label: step.label, reason: stepErr?.message || '模型请求失败'});
        }
      }

      if (signal.aborted) {
        const stopRequested = Boolean(state.assetRuns[capturedPipelineId]?.stopRequested);
        if (!stopRequested) {
          if (!useBackboneS3 && legacyStarted) {
            try { await completeStage('assets', capturedPipelineId, {status: 'failed', message: '已取消本次资产提取'}); } catch (_) {}
          }
          toast(ASSET_CANCEL_PRESERVED_MSG, false);
        }
        return {cancelHandled: true};
      }
      if (!isCurrent()) {
        return;
      }
      if (!extracted.length) {
        const detail = failures.map(f => `${f.label}：${f.reason}`).join('；') || '未提取到有效资产';
        state.assetExtractionError = `资产提取失败（已保留原有 S3 资产）：${detail}`;
        if (!useBackboneS3 && legacyStarted) {
          try { await completeStage('assets', capturedPipelineId, {status: 'failed', message: state.assetExtractionError}); } catch (_) {}
        }
        throw new Error(state.assetExtractionError);
      }

      const currentLocal = localData(pipeline);
      const previous = new Map(currentLocal.assets.map(item => [`${item.type}:${item.name}`, item]));
      const used = new Set();
      const mergedAssets = extracted
        .filter((item, index, list) => list.findIndex(v => `${v.type}:${v.name}` === `${item.type}:${item.name}`) === index)
        .map((item, index) => {
          const prev = previous.get(`${item.type}:${item.name}`);
          const merged = {
            ...item,
            preview: prev?.preview || '',
            assetId: prev?.assetId || '',
            status: prev?.preview ? 'ready' : 'pending',
          };
          return {...merged, id: uniqueAssetId(merged, index, used)};
        });

      if (signal.aborted) {
        if (!state.assetRuns[capturedPipelineId]?.stopRequested) {
          if (!useBackboneS3 && legacyStarted) {
            try { await completeStage('assets', capturedPipelineId, {status: 'failed', message: '已取消本次资产提取'}); } catch (_) {}
          }
          toast(ASSET_CANCEL_PRESERVED_MSG, false);
        }
        return {cancelHandled: true};
      }
      if (!isCurrent()) return;

      const savedS3 = await saveStageContent(
        pipeline,
        'S3',
        {assets: mergedAssets, source_script_version: sourceScriptVersion},
        {summary: `串行提取 ${mergedAssets.length} 项资产`, signal, isCurrent},
      );
      if (signal.aborted) {
        if (!state.assetRuns[capturedPipelineId]?.stopRequested) {
          toast(ASSET_CANCEL_PRESERVED_MSG, false);
        }
        return {cancelHandled: true};
      }
      if (!isCurrent()) return;

      clearAssetPoll(capturedPipelineId);
      if (savedS3?.locked) {
        if (failures.length) {
          const failText = failures.map(f => `${f.label}（${f.reason}）`).join('、');
          state.assetExtractionError = `旧后端 S3 阶段已锁定，本次提取结果仅保存在本地草稿（未写入后端 S3）；部分失败：${failText}`;
        }
        render();
        return;
      }
      if (failures.length) {
        const failText = failures.map(f => `${f.label}（${f.reason}）`).join('、');
        state.assetExtractionError = `部分类别提取失败：${failText}`;
        toast(`已提取 ${mergedAssets.length} 项并保存到后端 S3（版本 v${savedS3.version}）；部分失败：${failText}`, true);
      } else {
        toast(`已提取 ${mergedAssets.length} 项并保存到后端 S3（版本 v${savedS3.version}）`);
      }
    } catch (error) {
      if (signal.aborted || error?.name === 'AbortError') {
        if (!state.assetRuns[capturedPipelineId]?.stopRequested) {
          if (!useBackboneS3 && legacyStarted) {
            try { await completeStage('assets', capturedPipelineId, {status: 'failed', message: '已取消本次资产提取'}); } catch (_) {}
          }
          toast(ASSET_CANCEL_PRESERVED_MSG, false);
        }
        return {cancelHandled: true};
      }
      if (!state.assetExtractionError) state.assetExtractionError = error?.message || '资产提取失败';
      throw error;
    } finally {
      if (state.assetExtraction?.gen === thisGen) {
        state.assetExtraction = null;
      }
      render();
    }
  }


  async function assetGenerate(pipeline, assetId, options = {}) { return runEpisodeAssetGenerate(pipeline, assetId, options); }

    return {
      assetGenerate,
      generateAssets,
      parseStrictExtractedAssets
    };
  };
})();
