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

  // 暴露 S1～S6 剧集主干规范化与旧 4 阶段无损映射辅助器，供 production.html 主舞台与兼容页共享。
  const BACKBONE_STAGES = [
    { code: 'S1', key: 'planning_outline', label: '策划大纲', shortLabel: 'S1 策划大纲', legacyKey: 'script', defaultBucket: '01_script' },
    { code: 'S2', key: 'script_review', label: '剧本审校', shortLabel: 'S2 剧本审校', legacyKey: 'script', defaultBucket: '01_script' },
    { code: 'S3', key: 'assets_lookdev', label: '资产定妆', shortLabel: 'S3 资产定妆', legacyKey: 'assets', defaultBucket: '02_assets' },
    { code: 'S4', key: 'storyboard_design', label: '分镜设计', shortLabel: 'S4 分镜设计', legacyKey: 'video', defaultBucket: '03_storyboard' },
    { code: 'S5', key: 'animatic_i2v', label: '样片与 I2V', shortLabel: 'S5 样片与 I2V', legacyKey: 'video', defaultBucket: '04_video' },
    { code: 'S6', key: 'timeline_master', label: '时间线与母带', shortLabel: 'S6 时间线与母带', legacyKey: 'audio_compose', defaultBucket: '05_exports' },
  ];

  const LEGACY_STAGE_TO_BACKBONE = {
    script: 'S2',
    assets: 'S3',
    video: 'S4',
    audio_compose: 'S6',
  };

  function normalizeBackboneStageCode(raw) {
    const value = String(raw || '').trim();
    if (!value) return 'S1';
    const upper = value.toUpperCase();
    if (BACKBONE_STAGES.some(item => item.code === upper)) return upper;
    const lower = value.toLowerCase();
    const byKey = BACKBONE_STAGES.find(item => item.key === lower);
    if (byKey) return byKey.code;
    if (LEGACY_STAGE_TO_BACKBONE[lower]) return LEGACY_STAGE_TO_BACKBONE[lower];
    return 'S1';
  }

  function normalizeBackboneStatus(status) {
    const value = String(status || 'pending').trim().toLowerCase();
    if (value === 'queued') return 'pending';
    if (value === 'succeeded') return 'completed';
    if (value === 'canceled') return 'cancelled';
    if (value === 'waiting_gate') return 'waiting_review';
    if (['pending', 'running', 'waiting_review', 'paused', 'completed', 'failed', 'cancelled', 'interrupted'].includes(value)) {
      return value;
    }
    return 'pending';
  }

  function backboneStatusLabel(status) {
    const norm = normalizeBackboneStatus(status);
    return ({
      pending: '未开始',
      running: '托管运行中',
      waiting_review: '待门禁审阅',
      paused: '已暂停',
      completed: '已完成',
      failed: '执行失败',
      cancelled: '已终止',
      interrupted: '已中断',
    }[norm] || '未开始');
  }

  function extractStageTextContent(stage) {
    const content = stage?.current_content;
    if (typeof content === 'string') return content;
    if (content && typeof content === 'object') {
      if (typeof content.text === 'string') return content.text;
      if (typeof content.script_text === 'string') return content.script_text;
      if (typeof content.body === 'string') return content.body;
      if (typeof content.output_text === 'string') return content.output_text;
      const keys = Object.keys(content);
      if (keys.length) {
        try { return JSON.stringify(content, null, 2); } catch (_) { return ''; }
      }
    }
    return String(stage?.result?.output_text || '');
  }

  // 直接读取后端 S3 阶段内容真源，不回落 localStorage 假资产。
  function extractS3AssetsFromStage(stage) {
    const content = stage?.current_content;
    if (!content || typeof content !== 'object') return [];
    const list = Array.isArray(content.assets)
      ? content.assets
      : (Array.isArray(content.items) ? content.items : []);
    if (list.length) {
      return list.map((item, idx) => {
        if (typeof item === 'string') {
          return { id: `s3-asset-${idx + 1}`, name: item, kind: '定妆资产', status: 'pending', version: 1, prompt: '' };
        }
        return {
          id: String(item?.asset_id || item?.id || `s3-asset-${idx + 1}`),
          name: String(item?.name || item?.title || item?.asset_id || `资产 ${idx + 1}`),
          kind: String(item?.kind || item?.type || '定妆资产'),
          status: normalizeBackboneStatus(item?.status || 'pending'),
          version: item?.version ?? 1,
          prompt: String(item?.prompt || item?.description || ''),
        };
      });
    }
    if (Array.isArray(content.output_asset_ids) && content.output_asset_ids.length) {
      return content.output_asset_ids.map(id => ({
        id: String(id),
        name: String(id),
        kind: 'asset_ref',
        status: 'completed',
        version: 1,
        prompt: '',
      }));
    }
    return [];
  }

  function extractBackboneStages(pipeline) {
    const rawBackbone = Array.isArray(pipeline?.backbone_stages) ? pipeline.backbone_stages : [];
    const rawLegacy = Array.isArray(pipeline?.stages) ? pipeline.stages : [];
    const byCode = new Map();
    for (const item of rawBackbone) {
      if (!item || typeof item !== 'object') continue;
      const code = normalizeBackboneStageCode(item.stage_code || item.code || item.stage_key);
      byCode.set(code, item);
    }
    const legacyByKey = new Map();
    for (const item of rawLegacy) {
      if (item && typeof item === 'object' && item.stage) {
        legacyByKey.set(String(item.stage).toLowerCase(), item);
      }
    }
    return BACKBONE_STAGES.map(meta => {
      const found = byCode.get(meta.code);
      if (found) {
        return {
          stage_code: meta.code,
          stage_key: found.stage_key || meta.key,
          label: found.label || meta.label,
          shortLabel: meta.shortLabel,
          legacy_stage_key: found.legacy_stage_key || meta.legacyKey,
          default_bucket: found.default_bucket || meta.defaultBucket,
          status: normalizeBackboneStatus(found.status),
          version: Number.isInteger(Number(found.version)) && Number(found.version) >= 1 ? Number(found.version) : 1,
          current_content: found.current_content && typeof found.current_content === 'object' ? { ...found.current_content } : {},
          versions: Array.isArray(found.versions) ? [...found.versions] : [],
          pending_drafts: Array.isArray(found.pending_drafts) ? [...found.pending_drafts] : [],
          exports: Array.isArray(found.exports) ? [...found.exports] : [],
          stale: Boolean(found.stale),
          stale_reason: found.stale_reason || null,
          stale_source_stage: found.stale_source_stage || null,
          stale_source_version: found.stale_source_version || null,
          updated_at: found.updated_at || null,
        };
      }
      const legacy = legacyByKey.get(meta.legacyKey);
      const legacyText = String(legacy?.result?.output_text || '').trim();
      const legacyAssetIds = Array.isArray(legacy?.result?.output_asset_ids) ? [...legacy.result.output_asset_ids] : [];
      const legacyContent = {};
      if (legacyText && (meta.code === 'S2' || meta.code === 'S4' || meta.code === 'S6' || meta.code === 'S3')) {
        legacyContent.text = legacyText;
      }
      if (legacyAssetIds.length && meta.code === 'S3') {
        legacyContent.output_asset_ids = legacyAssetIds;
      }
      return {
        stage_code: meta.code,
        stage_key: meta.key,
        label: meta.label,
        shortLabel: meta.shortLabel,
        legacy_stage_key: meta.legacyKey,
        default_bucket: meta.defaultBucket,
        status: normalizeBackboneStatus(legacy?.status || 'pending'),
        version: Number.isInteger(Number(legacy?.version)) && Number(legacy?.version) >= 1 ? Number(legacy.version) : 1,
        current_content: legacyContent,
        versions: [],
        pending_drafts: [],
        exports: [],
        stale: false,
        stale_reason: null,
        stale_source_stage: null,
        stale_source_version: null,
        updated_at: legacy?.updated_at || null,
      };
    });
  }

  if (typeof window !== 'undefined') {
    window.GWEpisodeBackbone = {
      STAGES: BACKBONE_STAGES.map(item => ({ ...item })),
      normalizeStageCode: normalizeBackboneStageCode,
      normalizeStatus: normalizeBackboneStatus,
      statusLabel: backboneStatusLabel,
      extractBackboneStages,
      extractStageText: extractStageTextContent,
      extractS3Assets: extractS3AssetsFromStage,
    };
  }
})();
