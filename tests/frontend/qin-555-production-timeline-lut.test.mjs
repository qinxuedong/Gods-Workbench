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

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

import { readProductionControllerBundle } from './production-bundle-harness.mjs';

const controllerSource = readProductionControllerBundle();
const productionHtml = readFileSync('web/pages/production.html', 'utf8');

function createEnv({ fetchHandler }) {
  const elements = {};
  const makeEl = (tag, id = '') => {
    const el = {
      tagName: tag.toUpperCase(),
      id,
      innerHTML: '',
      textContent: '',
      value: '',
      src: '',
      alt: '',
      style: {},
      disabled: false,
      attributes: {},
      children: [],
      parentElement: null,
      classList: {
        _set: new Set(),
        add(c) { this._set.add(c); },
        remove(c) { this._set.delete(c); },
        contains(c) { return this._set.has(c); }
      },
      setAttribute(k, v) { this.attributes[k] = String(v); },
      getAttribute(k) { return this.attributes[k] ?? null; },
      removeAttribute(k) { delete this.attributes[k]; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      insertAdjacentHTML() {}
    };
    if (id) elements[id] = el;
    return el;
  };

  makeEl('span', 'currentProjectDisplayTitle');
  const monitorImg = makeEl('img', 'mainMonitorImage');
  const monitorFrame = makeEl('div', 'monitorFrame');
  monitorImg.parentElement = monitorFrame;
  makeEl('h3', 'currentShotTitle');
  makeEl('textarea', 'shotPromptInput');
  makeEl('div', 'shotTrackList');
  makeEl('span', 'timelinePlaybackStatus');
  makeEl('button', 'timelinePlayToggle');
  makeEl('div', 'timelineLutPanel');
  makeEl('span', 'timelineLutStatus');
  const legacyNotice = makeEl('div', 'timelineLutLegacyNotice');
  legacyNotice.classList.add('hidden');
  makeEl('select', 'timelineLutSelect');
  const slider = makeEl('input', 'timelineLutIntensity');
  slider.value = '1';
  makeEl('span', 'timelineLutIntensityValue');
  makeEl('button', 'timelineLutApplyBtn');
  makeEl('button', 'timelineLutClearBtn');

  const store = new Map();
  const context = {
    console,
    URL,
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    setTimeout,
    clearTimeout,
    Promise,
    localStorage: {
      getItem: k => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k)
    },
    location: { search: '?project_id=proj-555', pathname: '/static/pages/production.html', origin: 'http://127.0.0.1:2077' },
    document: {
      readyState: 'loading',
      getElementById: id => elements[id] || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {}
    },
    fetch: fetchHandler,
    window: null
  };
  context.window = context;
  vm.runInNewContext(controllerSource, context);
  return { api: context.WorkbenchProduction, elements };
}

test('QIN-555: production.html 包含调色 LUT 控件骨架与旧版提示容器', () => {
  for (const id of [
    'timelineLutPanel',
    'timelineLutStatus',
    'timelineLutLegacyNotice',
    'timelineLutSelect',
    'timelineLutIntensity',
    'timelineLutIntensityValue',
    'timelineLutApplyBtn',
    'timelineLutClearBtn'
  ]) {
    assert.ok(productionHtml.includes(`id="${id}"`), `缺少控件 #${id}`);
  }
  assert.ok(productionHtml.includes('旧版未登记 LUT，请重新选择已登记资产或清除'));
});

test('QIN-555: 制片页可选中已登记 LUT 资产、调节强度、CAS 写回、清除与处理 409 冲突', async () => {
  const putRequests = [];
  let manifestState = {
    manifest_id: 'timeline-0001',
    pipeline_id: 'ep-0001',
    project_id: 'proj-555',
    version: 2,
    tracks: [
      {
        track_id: 'video-01',
        kind: 'video',
        clips: [
          {
            shot_id: 'SC01_SH001',
            asset_id: 'asset-shot-0001',
            at: 0,
            duration: 2.5,
            overrides: { src: '/assets/shot-001.png#t=0,2.5' }
          }
        ]
      }
    ],
    metadata: {}
  };
  let nextPutConflict = false;

  const { api, elements } = createEnv({
    fetchHandler: async (url, options = {}) => {
      const target = String(url);
      if (target.includes('/api/asset-registry/assets?kind=lut')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            assets: [
              { id: 'asset-lut-warm', asset_id: 'asset-lut-warm', kind: 'lut', name: 'warm.cube', metadata: { lut: { title: 'Warm Film' } } },
              { id: 'asset-lut-cool', asset_id: 'asset-lut-cool', kind: 'lut', name: 'cool.cube', metadata: { lut: { title: 'Cool Night' } } }
            ]
          })
        };
      }
      if (target.includes('/api/episode-pipelines/ep-0001/timeline-manifest') && (!options.method || options.method === 'GET')) {
        return { ok: true, status: 200, json: async () => ({ timeline_manifest: structuredClone(manifestState) }) };
      }
      if (target.includes('/api/episode-pipelines/ep-0001/timeline-manifest') && options.method === 'PUT') {
        const body = JSON.parse(options.body);
        putRequests.push(body);
        if (nextPutConflict) {
          return {
            ok: false,
            status: 409,
            json: async () => ({ detail: { code: 'VERSION_CONFLICT', message: 'timeline_manifest 版本冲突' } })
          };
        }
        manifestState = {
          ...manifestState,
          version: Number(body.expected_version) + 1,
          tracks: body.tracks
        };
        return { ok: true, status: 200, json: async () => ({ timeline_manifest: structuredClone(manifestState) }) };
      }
      return { ok: false, status: 404, json: async () => ({ detail: { code: 'NOT_FOUND', message: 'not found' } }) };
    }
  });

  api.bindProductionContext({
    pipeline: { pipeline_id: 'ep-0001', project_id: 'proj-555', version: 1, stages: [], shots: [] }
  });
  await api.loadTimelineManifest('ep-0001');
  await api.loadLutAssets();

  assert.ok(elements.timelineLutSelect.innerHTML.includes('asset-lut-warm'));
  assert.ok(elements.timelineLutSelect.innerHTML.includes('Warm Film'));

  // 选中 LUT 与强度并保存
  elements.timelineLutSelect.value = 'asset-lut-warm';
  api.updateTimelineLutIntensity('0.75');
  assert.equal(elements.timelineLutIntensityValue.textContent, '0.75');

  const applied = await api.applyTimelineClipLut();
  assert.equal(applied.version, 3);
  assert.equal(putRequests.length, 1);
  assert.equal(putRequests[0].expected_version, 2);
  assert.deepEqual(putRequests[0].tracks[0].clips[0].overrides.lut, {
    lut_asset_id: 'asset-lut-warm',
    intensity: 0.75
  });
  assert.ok(elements.timelineLutStatus.textContent.includes('Warm Film'));

  // 清除 LUT
  const cleared = await api.clearTimelineClipLut();
  assert.equal(cleared.version, 4);
  assert.equal(putRequests[1].expected_version, 3);
  assert.equal('lut' in putRequests[1].tracks[0].clips[0].overrides, false);
  assert.equal(elements.timelineLutStatus.textContent, '未应用 LUT');

  // 409 CAS 冲突提示且不覆盖本地 manifest
  nextPutConflict = true;
  elements.timelineLutSelect.value = 'asset-lut-cool';
  const conflicted = await api.applyTimelineClipLut();
  assert.equal(conflicted, null);
  assert.equal(elements.timelineLutStatus.getAttribute('data-gw-degradation'), 'conflict');
  assert.ok(elements.timelineLutStatus.textContent.includes('版本冲突'));
  assert.equal(api.getState().timelineManifest.version, 4);
});

test('QIN-555: 选中携带旧版裸字符串 LUT 的片段时明确提示重新选择或清除', async () => {
  const { api, elements } = createEnv({
    fetchHandler: async (url) => {
      if (String(url).includes('/api/asset-registry/assets?kind=lut')) {
        return { ok: true, status: 200, json: async () => ({ assets: [] }) };
      }
      return { ok: false, status: 404, json: async () => ({ detail: { code: 'NOT_FOUND', message: 'not found' } }) };
    }
  });

  api.bindCurrentShot({
    id: 'SC01_SH001',
    shot_id: 'SC01_SH001',
    name: 'SC01_SH001',
    overrides: { lut: 'golden-hour.cube' }
  });

  assert.equal(elements.timelineLutLegacyNotice.classList.contains('hidden'), false);
  assert.equal(
    elements.timelineLutLegacyNotice.textContent,
    '旧版未登记 LUT，请重新选择已登记资产或清除'
  );
  assert.equal(elements.timelineLutSelect.value, '');
  assert.equal(elements.timelineLutStatus.getAttribute('data-gw-degradation'), 'degraded');
});
