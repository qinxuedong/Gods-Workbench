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

export function resolveHtmlScriptPaths(htmlRelPath, predicate, root = REPO_ROOT) {
  const html = fs.readFileSync(path.join(root, htmlRelPath), 'utf8');
  const paths = [];
  for (const match of html.matchAll(/<script\s+[^>]*src="([^"]+)"/g)) {
    const clean = match[1].split('?')[0];
    if (!clean.startsWith('/static/')) continue;
    const rel = `web/${clean.slice('/static/'.length)}`;
    if (!predicate || predicate(rel)) paths.push(rel);
  }
  return paths;
}

export function getEpisodePipelineScriptPaths(root = REPO_ROOT) {
  return resolveHtmlScriptPaths(
    'web/embeds/episode-pipeline.html',
    rel => rel.startsWith('web/js/modules/episode-pipeline/') || rel === 'web/js/modules/episode-pipeline.js',
    root,
  );
}

export function getProductionControllerScriptPaths(root = REPO_ROOT) {
  return resolveHtmlScriptPaths(
    'web/pages/production.html',
    rel =>
      rel === 'web/js/modules/episode-pipeline/episode-backbone.js' ||
      rel.startsWith('web/js/modules/production/') ||
      rel === 'web/js/controllers/production-controller.js',
    root,
  );
}

export const EPISODE_PIPELINE_SCRIPT_PATHS = getEpisodePipelineScriptPaths();
export const PRODUCTION_CONTROLLER_SCRIPT_PATHS = getProductionControllerScriptPaths();

export function readScriptsBundle(relPaths, root = REPO_ROOT) {
  return relPaths.map(rel => fs.readFileSync(path.join(root, rel), 'utf8')).join('\n;\n');
}

export function readEpisodePipelineBundle(root = REPO_ROOT) {
  return readScriptsBundle(getEpisodePipelineScriptPaths(root), root);
}

export function readProductionControllerBundle(root = REPO_ROOT) {
  return readScriptsBundle(getProductionControllerScriptPaths(root), root);
}

export function runEpisodePipelineBundle(context, root = REPO_ROOT) {
  for (const rel of getEpisodePipelineScriptPaths(root)) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    vm.runInContext(src, context, { filename: rel });
  }
}

export function runProductionControllerBundle(context, root = REPO_ROOT) {
  for (const rel of getProductionControllerScriptPaths(root)) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    vm.runInContext(src, context, { filename: rel });
  }
}
