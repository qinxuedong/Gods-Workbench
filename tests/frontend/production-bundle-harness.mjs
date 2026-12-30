/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, '../..');

export const EPISODE_PIPELINE_SCRIPT_PATHS = [
  'web/js/modules/episode-pipeline/episode-backbone.js',
  'web/js/modules/episode-pipeline/episode-state.js',
  'web/js/modules/episode-pipeline/episode-prompts.js',
  'web/js/modules/episode-pipeline/episode-assets-actions.js',
  'web/js/modules/episode-pipeline/episode-stage-sync.js',
  'web/js/modules/episode-pipeline/episode-script-view.js',
  'web/js/modules/episode-pipeline/episode-assets-view.js',
  'web/js/modules/episode-pipeline/episode-storyboard-cards.js',
  'web/js/modules/episode-pipeline/episode-storyboard-view.js',
  'web/js/modules/episode-pipeline/episode-video-view.js',
  'web/js/modules/episode-pipeline/episode-loader.js',
  'web/js/modules/episode-pipeline/episode-script-actions.js',
  'web/js/modules/episode-pipeline/episode-video-context.js',
  'web/js/modules/episode-pipeline/episode-video-actions.js',
  'web/js/modules/episode-pipeline/episode-chat-lock.js',
  'web/js/modules/episode-pipeline/episode-stage-persist.js',
  'web/js/modules/episode-pipeline/episode-assets-extract.js',
  'web/js/modules/episode-pipeline.js',
];

export const PRODUCTION_CONTROLLER_SCRIPT_PATHS = [
  'web/js/modules/episode-pipeline/episode-backbone.js',
  'web/js/modules/production/production-state.js',
  'web/js/modules/production/production-backbone-helpers.js',
  'web/js/modules/production/production-stage-view.js',
  'web/js/modules/production/production-episode-modal.js',
  'web/js/modules/production/production-stage-editor.js',
  'web/js/modules/production/production-conflict-modal.js',
  'web/js/modules/production/production-orchestration.js',
  'web/js/modules/production/production-timeline.js',
  'web/js/modules/production/production-timeline-lut.js',
  'web/js/modules/production/production-review-gate.js',
  'web/js/modules/production/production-routing.js',
  'web/js/modules/production/production-scene-catalog.js',
  'web/js/modules/production/production-s5-s6-media.js',
  'web/js/modules/production/production-s5-s6-tasks.js',
  'web/js/controllers/production-controller.js',
];

export function readScriptsBundle(relPaths, root = REPO_ROOT) {
  return relPaths.map(rel => fs.readFileSync(path.join(root, rel), 'utf8')).join('\n;\n');
}

export function readEpisodePipelineBundle(root = REPO_ROOT) {
  return readScriptsBundle(EPISODE_PIPELINE_SCRIPT_PATHS, root);
}

export function readProductionControllerBundle(root = REPO_ROOT) {
  return readScriptsBundle(PRODUCTION_CONTROLLER_SCRIPT_PATHS, root);
}

export function runEpisodePipelineBundle(context, root = REPO_ROOT) {
  for (const rel of EPISODE_PIPELINE_SCRIPT_PATHS) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    vm.runInContext(src, context, { filename: rel });
  }
}

export function runProductionControllerBundle(context, root = REPO_ROOT) {
  for (const rel of PRODUCTION_CONTROLLER_SCRIPT_PATHS) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    vm.runInContext(src, context, { filename: rel });
  }
}
