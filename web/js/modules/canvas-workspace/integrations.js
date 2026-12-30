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
 *
 */
/** 画布全局上下文总线与 Space Hotbox 场景注册 */
(function (global) {
  'use strict';
  const gw = (global.GW = global.GW || {});
  const registry = (gw._canvasWorkspaceModules = gw._canvasWorkspaceModules || {});
  registry.registerIntegrations = function registerIntegrations(targetGlobal) {
    const global = targetGlobal || window;
  // 向全站统一上下文总线注册画布场景读取器
  (function registerWorkbenchContextProvider() {
    const engine = global.CanvasWorkspaceEngine;
    const readCanvasContext = () => {
      const params = new URLSearchParams(global.location?.search || '');
      const selectedList = engine?.selectedNodeIds?.size
        ? Array.from(engine.selectedNodeIds).map(String)
        : (engine?.selectedNodeId ? [String(engine.selectedNodeId)] : []);
      const activeTasks = engine?.activeJobPolls?.size ? Array.from(engine.activeJobPolls.keys()).map(String) : [];
      return {
        page: '画布/分镜',
        projectId: engine?.currentCanvasMeta?.project_id
          || engine?.currentCanvasMeta?.project
          || params.get('project_id')
          || params.get('project')
          || null,
        episodeId: engine?.currentCanvasMeta?.episode_id || params.get('episode_id') || params.get('episode') || null,
        stage: 'canvas',
        selectedAssetIds: [],
        selectedNodeIds: selectedList,
        activeTaskIds: activeTasks,
        filters: engine?.currentCanvasId ? { canvasId: String(engine.currentCanvasId) } : {},
      };
    };
    const entry = ['storyboard', readCanvasContext, { view: 'canvas' }];
    if (global.GWContextProvider?.register) global.GWContextProvider.register(...entry);
    else (((global.GW = global.GW || {}).internal = global.GW.internal || {}).__gwContextProviderQueue = global.GW.internal.__gwContextProviderQueue || []).push(entry);
  })();

  // 向 Space Hotbox 注册画布选中卡片多动作闭环（独立代码块，降低并发冲突）
  (function registerCanvasSpaceHotbox() {
    const engine = global.CanvasWorkspaceEngine;
    const getSelectedNodes = () => {
      if (!engine || !Array.isArray(engine.nodes)) return [];
      const ids = engine.selectedNodeIds?.size
        ? Array.from(engine.selectedNodeIds)
        : (engine.selectedNodeId ? [engine.selectedNodeId] : []);
      const idSet = new Set(ids.map(String));
      return engine.nodes.filter((n) => idSet.has(String(n.entity_id)));
    };
    const findFirstOutputAsset = (nodes) => {
      for (const n of nodes) {
        if (n?.refs?.asset_id) return String(n.refs.asset_id);
        const rec = engine?.nodeRuntimeStates?.get?.(n.entity_id);
        if (Array.isArray(rec?.output_asset_ids) && rec.output_asset_ids.length) {
          return String(rec.output_asset_ids[0]);
        }
      }
      return null;
    };
    const duplicateSelectedNodes = () => {
      const selected = getSelectedNodes().filter((n) => n.kind !== 'scene_swimlane');
      if (!selected.length) return [];
      const created = [];
      for (const src of selected) {
        const clone = JSON.parse(JSON.stringify(src));
        const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        clone.entity_id = `node_${suffix}`;
        clone.title = `${src.title || src.kind || '节点'} (副本)`;
        clone.position = {
          x: Math.round((Number(src.position?.x) || 120) + 40),
          y: Math.round((Number(src.position?.y) || 120) + 40),
        };
        clone.refs = { asset_id: null, job_id: null };
        engine.nodes.push(clone);
        created.push(clone);
      }
      if (created.length) {
        engine.selectedNodeIds.clear();
        created.forEach((n) => engine.selectedNodeIds.add(n.entity_id));
        engine.selectedNodeId = created[0].entity_id;
        engine.renderAllNodes?.();
        engine.renderAllWires?.();
        engine.markDirty?.();
      }
      return created;
    };

    const provider = {
      isApplicable(snapshot) {
        if (typeof engine?.isCanvasActive === 'function' && !engine.isCanvasActive()) {
          if (!(Array.isArray(snapshot?.selectedNodeIds) && snapshot.selectedNodeIds.length > 0)) {
            return false;
          }
        }
        return getSelectedNodes().length > 0;
      },
      describeAction(actionId) {
        const selected = getSelectedNodes();
        const hasGroup = selected.some((n) => n.kind === 'scene_swimlane');
        const runnable = selected.some((n) => n.kind !== 'scene_swimlane');
        if (actionId === 'run_node') {
          return { disabled: !runnable };
        }
        if (actionId === 'duplicate_node') {
          return { disabled: !runnable };
        }
        if (actionId === 'toggle_group') {
          const nonGroupCount = selected.filter((n) => n.kind !== 'scene_swimlane').length;
          return {
            label: hasGroup ? '解组选中泳道' : '打组选中卡片',
            disabled: !hasGroup && nonGroupCount < 2,
          };
        }
        if (actionId === 'view_output') {
          const assetId = findFirstOutputAsset(selected);
          return { disabled: !assetId, badge: assetId ? '有输出' : '暂无' };
        }
        if (actionId === 'delete_node') {
          return { danger: true, disabled: selected.length === 0 };
        }
        return {};
      },
      execute(actionId, snapshot) {
        const selected = getSelectedNodes();
        if (!selected.length) return false;
        if (actionId === 'run_node') {
          const targets = selected.filter((n) => n.kind !== 'scene_swimlane');
          targets.forEach((node) => engine.runNode?.(node, 'single'));
          return targets.length > 0;
        }
        if (actionId === 'duplicate_node') {
          return duplicateSelectedNodes().length > 0;
        }
        if (actionId === 'toggle_group') {
          const hasGroup = selected.some((n) => n.kind === 'scene_swimlane');
          if (hasGroup) {
            const ok = Boolean(engine.ungroupSelectedNodes?.());
            if (!ok) engine.showBanner?.('info', '未找到可解组的场次泳道。');
            return ok;
          }
          const groupNode = engine.groupSelectedNodes?.();
          if (!groupNode) {
            engine.showBanner?.('info', '请至少选中 2 张非泳道卡片后再打组。');
            return false;
          }
          return true;
        }
        if (actionId === 'view_output') {
          const assetId = findFirstOutputAsset(selected);
          if (!assetId) return false;
          const openTargetAsset = () => {
            if (typeof global.GWAssetManager?.openAsset === 'function') {
              global.GWAssetManager.openAsset(assetId);
              return true;
            }
            const targetUrl = `/static/pages/assets.html?highlight=${encodeURIComponent(assetId)}`;
            if (!global.GW?.internal?.testDisableWindowOpen && global.location) {
              global.location.href = targetUrl;
            }
            return true;
          };
          if (engine?.isDirty && typeof engine.saveTopology === 'function') {
            return Promise.resolve(engine.saveTopology()).then((res) => {
              if (!res?.ok) {
                engine.showBanner?.('error', res?.message || '画布存在未保存编辑且保存失败，已取消跳转资产库。');
                return false;
              }
              return openTargetAsset();
            });
          }
          return openTargetAsset();
        }
        if (actionId === 'send_to_agent') {
          if (global.GlobalAgentDrawer?.open) {
            global.GlobalAgentDrawer.open({ source: 'space-hotbox', context: snapshot });
            return true;
          }
          if (global.GlobalAgentDrawer?.toggle) {
            global.GlobalAgentDrawer.toggle({ source: 'space-hotbox', context: snapshot });
            return true;
          }
          return false;
        }
        if (actionId === 'delete_node') {
          engine.deleteSelectedNodes?.();
          return true;
        }
        return false;
      },
    };

    const entry = ['canvas', provider];
    if (global.GWSpaceHotbox?.registerScene) global.GWSpaceHotbox.registerScene(...entry);
    else (((global.GW = global.GW || {}).internal = global.GW.internal || {}).spaceHotboxQueue = global.GW.internal.spaceHotboxQueue || []).push(entry);
  })();
  };
})(window);
