// [QIN-625] 资源文件夹选择、可达性预检与异步登记交互回归
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, {after} from 'node:test';
import {findJsBlockEnd, openAssetModuleHost} from './asset-view-harness.mjs';
import { readCssAggregate } from './css-aggregate.mjs';

const manager = [
    '../../web/js/modules/asset-manager/organize.js',
    '../../web/js/modules/asset-manager/organize-batch-ops.js',
    '../../web/js/modules/asset-manager/organize-boards-render.js',
    '../../web/js/modules/asset-manager/organize-boards.js',
    '../../web/js/modules/asset-manager/organize-dialogs.js',
    '../../web/js/modules/asset-manager/organize-folders-actions.js',
    '../../web/js/modules/asset-manager/organize-folders-render.js',
    '../../web/js/modules/asset-manager/organize-folders.js',
    '../../web/js/modules/asset-manager/organize-libraries-render.js',
    '../../web/js/modules/asset-manager/organize-libraries.js',
    '../../web/js/modules/asset-manager/organize-projects.js',
    '../../web/js/modules/asset-manager/organize-prompts.js',
    '../../web/js/modules/asset-manager/organize-state.js',
    '../../web/js/modules/asset-manager/detail-drawer.js',
    '../../web/js/modules/asset-manager/domain-gate.js',
    '../../web/js/modules/asset-manager/image-codec-fallback.js',
    '../../web/js/modules/asset-manager/registry-constants.js',
    '../../web/js/modules/asset-manager/registry-directory-settings.js',
    '../../web/js/modules/asset-manager/registry-events-board.js',
    '../../web/js/modules/asset-manager/registry-events-click.js',
    '../../web/js/modules/asset-manager/registry-events-folder.js',
    '../../web/js/modules/asset-manager/registry-events-group.js',
    '../../web/js/modules/asset-manager/registry-events-preview.js',
    '../../web/js/modules/asset-manager/registry-events-query.js',
    '../../web/js/modules/asset-manager/registry-events-selection.js',
    '../../web/js/modules/asset-manager/registry-events-source.js',
    '../../web/js/modules/asset-manager/registry-events-structure.js',
    '../../web/js/modules/asset-manager/registry-events-tag.js',
    '../../web/js/modules/asset-manager/registry-events-tree.js',
    '../../web/js/modules/asset-manager/registry-events.js',
    '../../web/js/modules/asset-manager/registry-filters-board.js',
    '../../web/js/modules/asset-manager/registry-filters-detail.js',
    '../../web/js/modules/asset-manager/registry-filters-facet.js',
    '../../web/js/modules/asset-manager/registry-filters-filter.js',
    '../../web/js/modules/asset-manager/registry-filters-folder.js',
    '../../web/js/modules/asset-manager/registry-filters-font.js',
    '../../web/js/modules/asset-manager/registry-filters-group.js',
    '../../web/js/modules/asset-manager/registry-filters-list.js',
    '../../web/js/modules/asset-manager/registry-filters-preview.js',
    '../../web/js/modules/asset-manager/registry-filters-query.js',
    '../../web/js/modules/asset-manager/registry-filters-rack.js',
    '../../web/js/modules/asset-manager/registry-filters-source.js',
    '../../web/js/modules/asset-manager/registry-filters-structure.js',
    '../../web/js/modules/asset-manager/registry-filters-tree.js',
    '../../web/js/modules/asset-manager/registry-filters-version.js',
    '../../web/js/modules/asset-manager/registry-filters-virtual.js',
    '../../web/js/modules/asset-manager/registry-filters.js',
    '../../web/js/modules/asset-manager/registry-grid-board.js',
    '../../web/js/modules/asset-manager/registry-grid-folder.js',
    '../../web/js/modules/asset-manager/registry-grid-group.js',
    '../../web/js/modules/asset-manager/registry-grid-query.js',
    '../../web/js/modules/asset-manager/registry-grid-source.js',
    '../../web/js/modules/asset-manager/registry-grid-structure.js',
    '../../web/js/modules/asset-manager/registry-grid-tree.js',
    '../../web/js/modules/asset-manager/registry-grid.js',
    '../../web/js/modules/asset-manager/registry-helpers.js',
    '../../web/js/modules/asset-manager/registry-index-jobs.js',
    '../../web/js/modules/asset-manager/registry-remote-actions.js',
    '../../web/js/modules/asset-manager/registry-render.js',
    '../../web/js/modules/asset-manager/registry-selection-board.js',
    '../../web/js/modules/asset-manager/registry-selection-group.js',
    '../../web/js/modules/asset-manager/registry-selection.js',
    '../../web/js/modules/asset-manager/registry-session.js',
    '../../web/js/modules/asset-manager/registry-state-group.js',
    '../../web/js/modules/asset-manager/registry-state-structure.js',
    '../../web/js/modules/asset-manager/registry-state.js',
    '../../web/js/modules/asset-manager/registry-structure-menu.js',
    '../../web/js/modules/asset-manager/registry-tree-board.js',
    '../../web/js/modules/asset-manager/registry-tree-folder.js',
    '../../web/js/modules/asset-manager/registry-tree-group.js',
    '../../web/js/modules/asset-manager/registry-tree-query.js',
    '../../web/js/modules/asset-manager/registry-tree-rack.js',
    '../../web/js/modules/asset-manager/registry-tree-structure.js',
    '../../web/js/modules/asset-manager/registry-tree-tree.js',
    '../../web/js/modules/asset-manager/registry-tree.js',
].map((p) => readFileSync(new URL(p, import.meta.url), 'utf8')).join('\n');
const organize = [
    '../../web/js/modules/asset-manager/settings.js',
    '../../web/js/modules/asset-manager/settings-data-location.js',
    '../../web/js/modules/asset-manager/settings-directory-browser.js',
    '../../web/js/modules/asset-manager/settings-index-jobs-render.js',
    '../../web/js/modules/asset-manager/settings-index-jobs.js',
    '../../web/js/modules/asset-manager/settings-preferences.js',
    '../../web/js/modules/asset-manager/settings-roots-actions.js',
    '../../web/js/modules/asset-manager/settings-roots-render.js',
    '../../web/js/modules/asset-manager/settings-roots.js',
    '../../web/js/modules/asset-manager/settings-state.js',
    '../../web/js/modules/asset-manager/settings-storage.js',
    '../../web/js/modules/asset-manager/settings-templates.js',
    '../../web/js/modules/asset-manager/settings-thumbnails-render.js',
    '../../web/js/modules/asset-manager/settings-thumbnails.js',
    '../../web/js/modules/asset-manager/detail-drawer.js',
    '../../web/js/modules/asset-manager/domain-gate.js',
    '../../web/js/modules/asset-manager/image-codec-fallback.js',
    '../../web/js/modules/asset-manager/registry-constants.js',
    '../../web/js/modules/asset-manager/registry-directory-settings.js',
    '../../web/js/modules/asset-manager/registry-events-board.js',
    '../../web/js/modules/asset-manager/registry-events-click.js',
    '../../web/js/modules/asset-manager/registry-events-folder.js',
    '../../web/js/modules/asset-manager/registry-events-group.js',
    '../../web/js/modules/asset-manager/registry-events-preview.js',
    '../../web/js/modules/asset-manager/registry-events-query.js',
    '../../web/js/modules/asset-manager/registry-events-selection.js',
    '../../web/js/modules/asset-manager/registry-events-source.js',
    '../../web/js/modules/asset-manager/registry-events-structure.js',
    '../../web/js/modules/asset-manager/registry-events-tag.js',
    '../../web/js/modules/asset-manager/registry-events-tree.js',
    '../../web/js/modules/asset-manager/registry-events.js',
    '../../web/js/modules/asset-manager/registry-filters-board.js',
    '../../web/js/modules/asset-manager/registry-filters-detail.js',
    '../../web/js/modules/asset-manager/registry-filters-facet.js',
    '../../web/js/modules/asset-manager/registry-filters-filter.js',
    '../../web/js/modules/asset-manager/registry-filters-folder.js',
    '../../web/js/modules/asset-manager/registry-filters-font.js',
    '../../web/js/modules/asset-manager/registry-filters-group.js',
    '../../web/js/modules/asset-manager/registry-filters-list.js',
    '../../web/js/modules/asset-manager/registry-filters-preview.js',
    '../../web/js/modules/asset-manager/registry-filters-query.js',
    '../../web/js/modules/asset-manager/registry-filters-rack.js',
    '../../web/js/modules/asset-manager/registry-filters-source.js',
    '../../web/js/modules/asset-manager/registry-filters-structure.js',
    '../../web/js/modules/asset-manager/registry-filters-tree.js',
    '../../web/js/modules/asset-manager/registry-filters-version.js',
    '../../web/js/modules/asset-manager/registry-filters-virtual.js',
    '../../web/js/modules/asset-manager/registry-filters.js',
    '../../web/js/modules/asset-manager/registry-grid-board.js',
    '../../web/js/modules/asset-manager/registry-grid-folder.js',
    '../../web/js/modules/asset-manager/registry-grid-group.js',
    '../../web/js/modules/asset-manager/registry-grid-query.js',
    '../../web/js/modules/asset-manager/registry-grid-source.js',
    '../../web/js/modules/asset-manager/registry-grid-structure.js',
    '../../web/js/modules/asset-manager/registry-grid-tree.js',
    '../../web/js/modules/asset-manager/registry-grid.js',
    '../../web/js/modules/asset-manager/registry-helpers.js',
    '../../web/js/modules/asset-manager/registry-index-jobs.js',
    '../../web/js/modules/asset-manager/registry-remote-actions.js',
    '../../web/js/modules/asset-manager/registry-render.js',
    '../../web/js/modules/asset-manager/registry-selection-board.js',
    '../../web/js/modules/asset-manager/registry-selection-group.js',
    '../../web/js/modules/asset-manager/registry-selection.js',
    '../../web/js/modules/asset-manager/registry-session.js',
    '../../web/js/modules/asset-manager/registry-state-group.js',
    '../../web/js/modules/asset-manager/registry-state-structure.js',
    '../../web/js/modules/asset-manager/registry-state.js',
    '../../web/js/modules/asset-manager/registry-structure-menu.js',
    '../../web/js/modules/asset-manager/registry-tree-board.js',
    '../../web/js/modules/asset-manager/registry-tree-folder.js',
    '../../web/js/modules/asset-manager/registry-tree-group.js',
    '../../web/js/modules/asset-manager/registry-tree-query.js',
    '../../web/js/modules/asset-manager/registry-tree-rack.js',
    '../../web/js/modules/asset-manager/registry-tree-structure.js',
    '../../web/js/modules/asset-manager/registry-tree-tree.js',
    '../../web/js/modules/asset-manager/registry-tree.js',
    '../../web/js/modules/asset-manager/organize-boards-render.js',
    '../../web/js/modules/asset-manager/organize-folders.js',
].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
const settings = [
    '../../web/js/modules/asset-manager/settings.js',
    '../../web/js/modules/asset-manager/settings-data-location.js',
    '../../web/js/modules/asset-manager/settings-directory-browser.js',
    '../../web/js/modules/asset-manager/settings-index-jobs-render.js',
    '../../web/js/modules/asset-manager/settings-index-jobs.js',
    '../../web/js/modules/asset-manager/settings-preferences.js',
    '../../web/js/modules/asset-manager/settings-roots-actions.js',
    '../../web/js/modules/asset-manager/settings-roots-render.js',
    '../../web/js/modules/asset-manager/settings-roots.js',
    '../../web/js/modules/asset-manager/settings-state.js',
    '../../web/js/modules/asset-manager/settings-storage.js',
    '../../web/js/modules/asset-manager/settings-templates.js',
    '../../web/js/modules/asset-manager/settings-thumbnails-render.js',
    '../../web/js/modules/asset-manager/settings-thumbnails.js',
    '../../web/js/modules/asset-manager/detail-drawer.js',
    '../../web/js/modules/asset-manager/domain-gate.js',
    '../../web/js/modules/asset-manager/image-codec-fallback.js',
    '../../web/js/modules/asset-manager/registry-constants.js',
    '../../web/js/modules/asset-manager/registry-directory-settings.js',
    '../../web/js/modules/asset-manager/registry-events-board.js',
    '../../web/js/modules/asset-manager/registry-events-click.js',
    '../../web/js/modules/asset-manager/registry-events-folder.js',
    '../../web/js/modules/asset-manager/registry-events-group.js',
    '../../web/js/modules/asset-manager/registry-events-preview.js',
    '../../web/js/modules/asset-manager/registry-events-query.js',
    '../../web/js/modules/asset-manager/registry-events-selection.js',
    '../../web/js/modules/asset-manager/registry-events-source.js',
    '../../web/js/modules/asset-manager/registry-events-structure.js',
    '../../web/js/modules/asset-manager/registry-events-tag.js',
    '../../web/js/modules/asset-manager/registry-events-tree.js',
    '../../web/js/modules/asset-manager/registry-events.js',
    '../../web/js/modules/asset-manager/registry-filters-board.js',
    '../../web/js/modules/asset-manager/registry-filters-detail.js',
    '../../web/js/modules/asset-manager/registry-filters-facet.js',
    '../../web/js/modules/asset-manager/registry-filters-filter.js',
    '../../web/js/modules/asset-manager/registry-filters-folder.js',
    '../../web/js/modules/asset-manager/registry-filters-font.js',
    '../../web/js/modules/asset-manager/registry-filters-group.js',
    '../../web/js/modules/asset-manager/registry-filters-list.js',
    '../../web/js/modules/asset-manager/registry-filters-preview.js',
    '../../web/js/modules/asset-manager/registry-filters-query.js',
    '../../web/js/modules/asset-manager/registry-filters-rack.js',
    '../../web/js/modules/asset-manager/registry-filters-source.js',
    '../../web/js/modules/asset-manager/registry-filters-structure.js',
    '../../web/js/modules/asset-manager/registry-filters-tree.js',
    '../../web/js/modules/asset-manager/registry-filters-version.js',
    '../../web/js/modules/asset-manager/registry-filters-virtual.js',
    '../../web/js/modules/asset-manager/registry-filters.js',
    '../../web/js/modules/asset-manager/registry-grid-board.js',
    '../../web/js/modules/asset-manager/registry-grid-folder.js',
    '../../web/js/modules/asset-manager/registry-grid-group.js',
    '../../web/js/modules/asset-manager/registry-grid-query.js',
    '../../web/js/modules/asset-manager/registry-grid-source.js',
    '../../web/js/modules/asset-manager/registry-grid-structure.js',
    '../../web/js/modules/asset-manager/registry-grid-tree.js',
    '../../web/js/modules/asset-manager/registry-grid.js',
    '../../web/js/modules/asset-manager/registry-helpers.js',
    '../../web/js/modules/asset-manager/registry-index-jobs.js',
    '../../web/js/modules/asset-manager/registry-remote-actions.js',
    '../../web/js/modules/asset-manager/registry-render.js',
    '../../web/js/modules/asset-manager/registry-selection-board.js',
    '../../web/js/modules/asset-manager/registry-selection-group.js',
    '../../web/js/modules/asset-manager/registry-selection.js',
    '../../web/js/modules/asset-manager/registry-session.js',
    '../../web/js/modules/asset-manager/registry-state-group.js',
    '../../web/js/modules/asset-manager/registry-state-structure.js',
    '../../web/js/modules/asset-manager/registry-state.js',
    '../../web/js/modules/asset-manager/registry-structure-menu.js',
    '../../web/js/modules/asset-manager/registry-tree-board.js',
    '../../web/js/modules/asset-manager/registry-tree-folder.js',
    '../../web/js/modules/asset-manager/registry-tree-group.js',
    '../../web/js/modules/asset-manager/registry-tree-query.js',
    '../../web/js/modules/asset-manager/registry-tree-rack.js',
    '../../web/js/modules/asset-manager/registry-tree-structure.js',
    '../../web/js/modules/asset-manager/registry-tree-tree.js',
    '../../web/js/modules/asset-manager/registry-tree.js',
].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
const css = readCssAggregate(new URL('../../web/css/pages/asset-manager.css', import.meta.url));
const acceptedIndexStart = organize.indexOf('function acceptedAssetIndexJobId(');
const acceptedIndexEnd = organize.indexOf('\nasync function attachPathToAssetBoard', acceptedIndexStart);
const confirmStart = organize.indexOf('async function confirmBoardSource(');
const confirmEnd = organize.indexOf('\nexport {', confirmStart);
const attachStart = organize.indexOf('async function attachPathToAssetBoard(');
const attachEnd = organize.indexOf('\nasync function refreshCASReadState', attachStart);
const waitStart = manager.indexOf('async function waitForAssetIndexJob(');
const waitEnd = manager.indexOf('\nasync function copyTextToClipboard', waitStart);
assert.ok(acceptedIndexStart >= 0 && acceptedIndexEnd > acceptedIndexStart);
assert.ok(confirmStart >= 0 && confirmEnd > confirmStart);
assert.ok(attachStart >= 0 && attachEnd > attachStart);
assert.ok(waitStart >= 0 && waitEnd > waitStart);
const acceptedIndexSource = organize.slice(acceptedIndexStart, acceptedIndexEnd);
const confirmSource = organize.slice(confirmStart, confirmEnd);
const attachSource = organize.slice(attachStart, attachEnd);
const waitSource = manager.slice(waitStart, waitEnd);

const pickerStart = manager.indexOf("if(target.closest?.('[data-board-source-pick]')){");
const pickerEnd = pickerStart >= 0 ? findJsBlockEnd(manager, pickerStart) : -1;
assert.ok(pickerStart >= 0 && pickerEnd > pickerStart, '资源文件夹选择入口必须存在');
const pickerHandler = manager.slice(pickerStart, pickerEnd);

const nativeSetTimeout = globalThis.setTimeout;
const nativeClearTimeout = globalThis.clearTimeout;
const nativeSetInterval = globalThis.setInterval;
const nativeClearInterval = globalThis.clearInterval;
let regOrgHostPromise = null;
function getRegOrgHost() {
  if (!regOrgHostPromise) regOrgHostPromise = openAssetModuleHost({
    fetchImpl: async (url, init) => {
      const u = String(url);
      const json = (data, status = 200) => ({ok: status >= 200 && status < 300, status, headers: {get: () => 'application/json'}, json: async () => data, text: async () => JSON.stringify(data)});
      const toResp = (out) => (out && typeof out.json === 'function') ? out : json(out);
      if (u.includes('/api/settings/directories/pick-native') && regOrgDispatch.pickNative) return toResp(await regOrgDispatch.pickNative(init));
      if (u.includes('/api/storage-settings/browse') && regOrgDispatch.browse) return toResp(await regOrgDispatch.browse(u, init));
      if (u.includes('/api/asset-registry/workspace-jobs/') && regOrgDispatch.getJob) return regOrgDispatch.getJob(u, init);
      if (u.includes('/api/storage-settings') && regOrgDispatch.getStorage) return regOrgDispatch.getStorage(u, init);
      return json({ok: true, items: [], assets: [], total: 0, libraries: [], roots: []});
    },
  });
  regOrgHostPromise.then(h => {
    if (!h.__nativeTimersPatched) {
      h.__nativeTimersPatched = true;
      h.__liveTimeouts = new Set();
      h.__liveIntervals = new Set();
      h.patchGlobal('setTimeout', (fn, ms, ...rest) => {
        const id = nativeSetTimeout((...cbArgs) => { h.__liveTimeouts.delete(id); if (fn) fn(...cbArgs); }, ms, ...rest);
        h.__liveTimeouts.add(id);
        return id;
      });
      h.patchGlobal('clearTimeout', id => { h.__liveTimeouts.delete(id); nativeClearTimeout(id); });
      h.patchGlobal('setInterval', (fn, ms, ...rest) => {
        const id = nativeSetInterval(fn, ms, ...rest);
        h.__liveIntervals.add(id);
        return id;
      });
      h.patchGlobal('clearInterval', id => { h.__liveIntervals.delete(id); nativeClearInterval(id); });
    }
    return h;
  });
  return regOrgHostPromise;
}
const regOrgDispatch = { pickNative: null, browse: null, getJob: null, getStorage: null };
after(async () => {
  if (regOrgHostPromise) {
    const h = await regOrgHostPromise;
    for (const id of h.__liveTimeouts || []) nativeClearTimeout(id);
    for (const id of h.__liveIntervals || []) nativeClearInterval(id);
    await new Promise(resolve => nativeSetTimeout(resolve, 30));
    for (const id of h.__liveTimeouts || []) nativeClearTimeout(id);
    for (const id of h.__liveIntervals || []) nativeClearInterval(id);
    h.dispose();
  }
});

async function pickerHarness({ select = true, validate = async path => path } = {}) {
  const h = await getRegOrgHost();
  const boardSourceState = await h.state('boardSourceState');
  Object.assign(boardSourceState, {open: true, generation: 0, path: '', error: '', picking: false, validating: false, name: '', nameCustom: false, pickedValidatedPath: ''});
  const calls = { validate: 0, confirm: 0, render: 0, status: [], options: null };
  const target = { closest: selector => selector === '[data-board-source-pick]' ? {} : null };
  regOrgDispatch.pickNative = async () => ({status: 'cancelled', path: ''});
  regOrgDispatch.browse = async () => ({ok: true, status: 200, headers: {get: () => 'application/json'}, json: async () => ({path: 'Z:/shared/library'}), text: async () => '{"path":"Z:/shared/library"}'});
  if (!select) {
    regOrgDispatch.pickNative = async () => ({status: 'cancelled', path: ''});
  } else {
    regOrgDispatch.pickNative = async () => ({status: 'selected', path: 'Z:/shared/library'});
    regOrgDispatch.browse = async (url, init) => {
      calls.validate += 1;
      try {
        const validated = await validate('Z:/shared/library');
        return {ok: true, status: 200, headers: {get: () => 'application/json'}, json: async () => ({path: validated}), text: async () => JSON.stringify({path: validated})};
      } catch (err) {
        const status = err?.status || 503;
        const msg = err?.message || 'backend unavailable';
        return {ok: false, status, headers: {get: () => 'application/json'}, json: async () => ({detail: {code: 'DIR_UNAVAILABLE', message: msg}, message: msg}), text: async () => JSON.stringify({detail: {code: 'DIR_UNAVAILABLE', message: msg}, message: msg})};
      }
    };
  }
  await h.openGate();
  const orgApi = await h.domainApi('organize');
  await h.domainApi('settings');
  if (!orgApi.__pickerSpyInstalled) {
    Object.defineProperty(orgApi, '__pickerSpyInstalled', {value: true, configurable: true});
    const origConfirm = orgApi.confirmBoardSource;
    const origRender = orgApi.renderBoardSourceModal;
    orgApi.__callsRef = null;
    orgApi.confirmBoardSource = (...args) => {
      const ref = orgApi.__callsRef;
      if (ref) { ref.confirm += 1; ref.options = args[0] ?? null; }
      return typeof origConfirm === 'function' ? origConfirm(...args) : undefined;
    };
    orgApi.renderBoardSourceModal = () => {
      if (orgApi.__callsRef) orgApi.__callsRef.render += 1;
    };
  }
  orgApi.__callsRef = calls;
  const handleBoardClicks = await h.get('handleBoardClicks');
  return {
    state: boardSourceState,
    calls,
    run: async () => {
      try {
        await handleBoardClicks({target}, target);
      } finally {
        orgApi.__callsRef = null;
      }
    },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('服务端目录可达性预检只读，并采用服务端规范化路径', async () => {
  const start = settings.indexOf('async function validateServerResourceDirectory(');
  const end = settings.indexOf('\nasync function fillServerDirectoryFromNative', start);
  assert.ok(start >= 0 && end > start);
  const source = settings.slice(start, end);
  let request;
  const validate = new Function('assetManagerHttp', 'apiJsonResponse', `${source}\nreturn validateServerResourceDirectory;`)(
    {
      request: (url, options) => {
        request = { url, options };
        return Promise.resolve({ path: 'Z:/shared/library' });
      },
    },
    async response => response,
  );

  assert.equal(await validate(' Z:/shared/library '), 'Z:/shared/library');
  assert.match(request.url, /^\/api\/storage-settings\/browse\?path=/);
  assert.equal(request.options.method, 'GET');
  assert.equal(request.options.body, undefined);
  await assert.rejects(() => validate('  '), /请选择资源文件夹/);
});

test('取消选择不发预检或登记请求', async () => {
  const harness = await pickerHarness({ select: false });
  await harness.run();
  assert.equal(harness.calls.validate, 0);
  assert.equal(harness.calls.confirm, 0);
  assert.equal(harness.state.picking, false);
});

test('1500ms 与 5000ms 慢预检期间显示检查状态，完成前不提交', { timeout: 15000 }, async () => {
  for (const delayMs of [1500, 5000]) {
    const gate = deferred();
    const entered = deferred();
    const harness = await pickerHarness({
      validate: path => {
        entered.resolve();
        return gate.promise.then(() => path);
      },
    });
    const pending = harness.run();
    await entered.promise;
    assert.equal(harness.state.validating, true);
    assert.equal(harness.calls.confirm, 0);
    await new Promise(resolve => setTimeout(resolve, delayMs));
    assert.equal(harness.state.validating, true);
    assert.equal(harness.calls.confirm, 0);
    gate.resolve();
    await pending;
    assert.equal(harness.calls.confirm, 0);
    assert.equal(harness.state.validating, false);
    assert.equal(harness.state.path, 'Z:/shared/library');
    assert.equal(harness.calls.options, null);
  }

  assert.match(manager, /\[data-board-source-confirm\][\s\S]*confirmBoardSource/);
  assert.match(organize, /正在检查服务端目录访问权限；关闭可取消，检查不会写入授权或来源/);
  assert.match(organize, /boardSourceState\.saving \? 'disabled' : ''/);
});

test('关闭弹窗后丢弃迟到的可达性响应', async () => {
  const gate = deferred();
  const entered = deferred();
  const harness = await pickerHarness({
    validate: path => {
      entered.resolve();
      return gate.promise.then(() => path);
    },
  });
  const pending = harness.run();
  await entered.promise;
  harness.state.open = false;
  harness.state.generation += 1;
  harness.state.validating = false;
  gate.resolve();
  await pending;
  assert.equal(harness.calls.confirm, 0);
  assert.equal(harness.state.error, '');
});

test('后端不可达提示不触发登记；受理文案保持 pending 语义', async () => {
  const harness = await pickerHarness({
    validate: async () => { throw Object.assign(new Error('backend unavailable'), { status: 503 }); },
  });
  await harness.run();
  assert.equal(harness.calls.confirm, 0);
  assert.equal(harness.state.error, '当前文件夹后端不可访问，需授权（共享）给后端');
  assert.match(organize, /已受理资源文件夹.*正在建立索引/);
  assert.doesNotMatch(organize, /已添加完成/);
});

function confirmHarness({ reindexResult, selectedId = 'source-1', sourcePath = 'Z:/shared/library', attachPathToAssetBoard, waitForAssetIndexJob } = {}) {
  const library = { id: 'source-1', name: '已有来源', path: 'Z:/shared/library' };
  const localLibraries = [library];
  const state = {
    open: true,
    generation: 7,
    existingId: selectedId,
    name: '已有来源',
    path: sourcePath,
    error: '',
    saving: false,
    picking: false,
    validating: false,
  };
  const calls = { reindex: [], close: 0, renderModal: 0, status: [], wait: [], waitPromise: null };
  const fields = {
    boardSourceExisting: { value: selectedId },
    boardSourceName: { value: '已有来源' },
    boardSourcePath: { value: sourcePath },
  };
  const run = new Function(
    'boardSourceState', 'document', 'localLibraries', 'storageCleanName', 'reindexAssetSource',
    'renderBoardSourceModal', 'attachPathToAssetBoard', 'closeBoardSourceModal', 'assetAllowedRootPaths',
    'loadAssetAllowedRootPaths', 'refreshRegistryFacetData', 'notifyShellTreeSnapshot', 'render', 'setStatus', 'waitForAssetIndexJob',
    `${acceptedIndexSource}\n${confirmSource}\nreturn confirmBoardSource;`,
  )(
    state,
    { getElementById: id => fields[id] || null },
    localLibraries,
    (name, fallback) => name || fallback,
    async id => { calls.reindex.push(id); return reindexResult; },
    () => { calls.renderModal += 1; },
    attachPathToAssetBoard || (async () => { throw new Error('意外进入新来源登记'); }),
    () => { calls.close += 1; state.generation += 1; state.open = false; state.saving = false; state.error = ''; },
    new Map(),
    () => Promise.resolve(),
    () => Promise.resolve(),
    () => {},
    () => {},
    message => calls.status.push(message),
    (jobId, sourceName) => {
      calls.wait.push({ jobId, sourceName });
      calls.waitPromise = waitForAssetIndexJob ? waitForAssetIndexJob(jobId, sourceName) : Promise.resolve(null);
      return calls.waitPromise;
    },
  );
  return { library, localLibraries, state, calls, run };
}

function failedScanWaitHarness(scanJob, _statusCb) {
  const calls = { polls: [], indexStates: [], renders: 0 };
  return {
    calls,
    wait: async (jobId, sourceName) => {
      const h = await getRegOrgHost();
      const realWait = await h.get('waitForAssetIndexJob');
      regOrgDispatch.getJob = async (u) => {
        const m = u.match(/workspace-jobs\/([^/?]+)/);
        calls.polls.push(m ? decodeURIComponent(m[1]) : jobId);
        return {ok: true, status: 200, headers: {get: () => 'application/json'}, json: async () => ({job: scanJob}), text: async () => JSON.stringify({job: scanJob})};
      };
      try {
        const res = await realWait(jobId, sourceName);
        calls.indexStates.push(await h.state('currentIndexState'));
        return res;
      } finally {
        regOrgDispatch.getJob = null;
      }
    },
  };
}

function knownSourceAttach({ localLibraries, reindexAssetSource, status }) {
  return new Function(
    'ensureCreateLibraryPathAllowedRoot', 'apiJsonResponse', 'assetManagerApi', 'applyStorageSettingsData',
    'pathCompareKey', 'localLibraries', 'storageCleanName', 'setStatus', 'reindexAssetSource',
    `${acceptedIndexSource}\n${attachSource}\nreturn attachPathToAssetBoard;`,
  )(
    async () => true,
    async response => response,
    { getStorageSettings: () => Promise.resolve({}) },
    () => {},
    value => String(value || '').replace(/\\/g, '/').toLowerCase(),
    localLibraries,
    (name, fallback) => name || fallback,
    status,
    reindexAssetSource,
  );
}

test('已有来源索引启动失败或缺少 job_id 时保留选择并显示错误', async () => {
  const cases = [
    { result: { ok: false, error: 'request rejected' }, error: 'request rejected' },
    { result: { ok: true, data: {} }, error: '索引任务未返回有效任务编号' },
  ];
  for (const item of cases) {
    const harness = confirmHarness({ reindexResult: item.result });
    const before = structuredClone(harness.localLibraries);
    await harness.run();
    assert.equal(harness.state.open, true);
    assert.equal(harness.state.saving, false);
    assert.equal(harness.state.existingId, 'source-1');
    assert.equal(harness.state.path, 'Z:/shared/library');
    assert.equal(harness.state.error, item.error);
    assert.equal(harness.calls.close, 0);
    assert.deepEqual(harness.calls.wait, []);
    assert.equal(harness.calls.status.includes('已受理资源文件夹“已有来源”，正在建立索引'), false);
    assert.deepEqual(harness.localLibraries, before);
  }
});

test('重复添加已登记路径的索引启动失败不伪报受理', async () => {
  const calls = { reindex: [], status: [] };
  const harness = confirmHarness({
    selectedId: '',
    reindexResult: { ok: false, error: 'request rejected' },
    attachPathToAssetBoard: null,
  });
  const attach = knownSourceAttach({
    localLibraries: harness.localLibraries,
    reindexAssetSource: async id => { calls.reindex.push(id); return { ok: false, error: 'request rejected' }; },
    status: message => calls.status.push(message),
  });
  const direct = new Function(
    'boardSourceState', 'document', 'localLibraries', 'storageCleanName', 'reindexAssetSource',
    'renderBoardSourceModal', 'attachPathToAssetBoard', 'closeBoardSourceModal', 'assetAllowedRootPaths',
    'loadAssetAllowedRootPaths', 'refreshRegistryFacetData', 'notifyShellTreeSnapshot', 'render', 'setStatus', 'waitForAssetIndexJob',
    `${acceptedIndexSource}\n${confirmSource}\nreturn confirmBoardSource;`,
  )(
    harness.state,
    { getElementById: id => ({ boardSourceExisting: { value: '' }, boardSourceName: { value: '已有来源' }, boardSourcePath: { value: 'Z:/shared/library' } })[id] || null },
    harness.localLibraries,
    (name, fallback) => name || fallback,
    async id => { calls.reindex.push(id); return { ok: false, error: 'request rejected' }; },
    () => {},
    attach,
    () => { harness.calls.close += 1; harness.state.open = false; },
    new Map(),
    () => Promise.resolve(),
    () => Promise.resolve(),
    () => {},
    () => {},
    message => { calls.status.push(message); harness.calls.status.push(message); },
    () => { harness.calls.wait.push(true); return Promise.resolve(null); },
  );
  await direct({ atomicRegistration: true });
  assert.deepEqual(calls.reindex, ['source-1']);
  assert.equal(harness.state.open, true);
  assert.equal(harness.state.error, 'request rejected');
  assert.equal(harness.calls.close, 0);
  assert.equal(harness.calls.wait.length, 0);
  assert.equal(harness.calls.status.includes('已受理资源文件夹“已有来源”，正在建立索引'), false);
});

test('已有来源的 202 任务后续失败会轮询并显示终态错误', async () => {
  const status = [];
  const scanJob = { status: 'failed', error_code: 'SCAN_FAILED' };
  const h0 = await getRegOrgHost();
  const nsStruct = await h0.importRel('registry-state-structure.js');
  const waitHarness = failedScanWaitHarness(scanJob, m => status.push(m));
  const realJob = {
    job_id: 'job-accepted-1',
    status: 'failed',
    error_code: 'SCAN_FAILED',
  };
  regOrgDispatch.getJob = null;
  const baseWait = waitHarness.wait;
  waitHarness.wait = async (jobId, sourceName) => {
    const out = await baseWait(jobId, sourceName);
    status.push(nsStruct.currentStatusText);
    return out;
  };
  const harness = confirmHarness({
    reindexResult: { ok: true, data: { job_id: 'job-accepted-1' } },
    waitForAssetIndexJob: waitHarness.wait,
  });
  const before = structuredClone(harness.localLibraries);
  await harness.run();
  assert.equal(harness.state.open, false);
  assert.equal(harness.calls.close, 1);
  assert.deepEqual(harness.calls.wait, [{ jobId: 'job-accepted-1', sourceName: '已有来源' }]);
  await harness.calls.waitPromise;
  assert.deepEqual(waitHarness.calls.polls, ['job-accepted-1']);
  assert.deepEqual(waitHarness.calls.indexStates, ['failed']);
  assert.equal(status.at(-1), '素材库“已有来源”索引失败：SCAN_FAILED');
  assert.equal(harness.calls.status.includes('已受理资源文件夹“已有来源”，正在建立索引'), true);
  assert.deepEqual(harness.localLibraries, before);
});

test('选择按钮与状态说明可见，焦点态仍保留', () => {
  assert.match(organize, /data-board-source-pick aria-label="选择文件夹"/);
  assert.match(organize, /role="status" aria-live="polite"/);
  assert.match(css, /\.board-source-path-row \{ display:grid; grid-template-columns:minmax\(0,1fr\) 38px;/);
  assert.match(css, /:focus-visible/);
  assert.match(organize, /waitForAssetIndexJob\(source\.job_id, source\.name\)/);
});
