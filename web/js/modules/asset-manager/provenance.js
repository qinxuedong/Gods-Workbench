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

// MVP2-T8（issue #383）资产详情 provenance 链展示。
// 只做纯渲染与导航分发：不发网络请求、不依赖框架、不生成任何 URL；
// 所有动态文本一律转义后输出，节点点击只把 (kind, id) 分发给宿主注入的
// 导航回调，由宿主决定路由去向（测试注入 mock 回调即可验证）。

export const PROVENANCE_UNKNOWN_TEXT = '未知';

// 链条五环定义：kind 用于导航分发与 DOM 标记，label 为固定中文文案。
const PROVENANCE_NODE_KINDS = [
    { kind: 'asset', label: '成片' },
    { kind: 'version', label: '版本' },
    { kind: 'task', label: '任务' },
    { kind: 'shot', label: '镜头' },
    { kind: 'reference', label: '参考素材' },
];

function escapeHtml(value = '') {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function firstNonEmptyText(...values) {
    for (const value of values) {
        if (typeof value === 'string' && value.trim()) return value.trim();
        if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    }
    return null;
}

function nonEmptyStringList(values) {
    if (!Array.isArray(values)) return [];
    return values
        .filter(id => typeof id === 'string' && id.trim())
        .map(id => id.trim());
}

// 规范化来源链：仅接受对象；version 兼容 QIN-440 契约字段 artifact_version_id；
// shot_ids 兼容 QIN-440 契约数组字段，缺省时回退兼容单数 shot_id；
// reference_asset_ids 只保留非空字符串。链整体缺失时返回 null。
export function normalizeProvenance(item) {
    const provenance = item && typeof item === 'object' && !Array.isArray(item) ? item.provenance : null;
    if (!provenance || typeof provenance !== 'object' || Array.isArray(provenance)) return null;
    const shotIdsFromList = nonEmptyStringList(provenance.shot_ids);
    const fallbackShotId = firstNonEmptyText(provenance.shot_id);
    const shotIds = shotIdsFromList.length ? shotIdsFromList : (fallbackShotId ? [fallbackShotId] : []);
    return {
        assetId: firstNonEmptyText(item.asset_id, item.id),
        version: firstNonEmptyText(provenance.version, provenance.artifact_version_id),
        taskId: firstNonEmptyText(provenance.task_id),
        shotId: shotIds[0] || null,
        shotIds,
        referenceAssetIds: nonEmptyStringList(provenance.reference_asset_ids),
    };
}

// 展开为按链序排列的节点；缺失字段 known=false，渲染为「未知」且不可导航。
export function provenanceNodes(item) {
    const provenance = normalizeProvenance(item);
    if (!provenance) return [];
    const labels = Object.fromEntries(PROVENANCE_NODE_KINDS.map(spec => [spec.kind, spec.label]));
    const nodes = [
        { kind: 'asset', label: labels.asset, id: provenance.assetId, known: Boolean(provenance.assetId) },
        { kind: 'version', label: labels.version, id: provenance.version, known: Boolean(provenance.version) },
        { kind: 'task', label: labels.task, id: provenance.taskId, known: Boolean(provenance.taskId) },
    ];
    if (provenance.shotIds.length) {
        for (const id of provenance.shotIds) {
            nodes.push({ kind: 'shot', label: labels.shot, id, known: true });
        }
    } else {
        nodes.push({ kind: 'shot', label: labels.shot, id: null, known: false });
    }
    if (provenance.referenceAssetIds.length) {
        for (const id of provenance.referenceAssetIds) {
            nodes.push({ kind: 'reference', label: labels.reference, id, known: true });
        }
    } else {
        nodes.push({ kind: 'reference', label: labels.reference, id: null, known: false });
    }
    return nodes;
}

function renderKnownNode(node, navigable = true) {
    if (!navigable) {
        return `<span class="prov-node prov-node-static" data-prov-kind="${escapeHtml(node.kind)}" data-prov-static="1" aria-disabled="true" title="${escapeHtml(node.label)} ${escapeHtml(node.id)}（暂无跳转目标）" style="border:1px solid var(--line);border-radius:8px;padding:2px 8px;opacity:.85;cursor:default;">${escapeHtml(node.label)}：${escapeHtml(node.id)}</span>`;
    }
    return `<button class="prov-node" type="button" data-prov-kind="${escapeHtml(node.kind)}" data-prov-id="${escapeHtml(node.id)}" title="跳转到${escapeHtml(node.label)} ${escapeHtml(node.id)}" style="background:none;border:1px solid var(--line);border-radius:8px;padding:2px 8px;font:inherit;color:inherit;cursor:pointer;">${escapeHtml(node.label)}：${escapeHtml(node.id)}</button>`;
}

function renderUnknownNode(node) {
    return `<span class="prov-node prov-node-unknown" data-prov-kind="${escapeHtml(node.kind)}" title="${escapeHtml(node.label)}未知" style="border:1px dashed var(--line);border-radius:8px;padding:2px 8px;opacity:.65;">${escapeHtml(node.label)}：${PROVENANCE_UNKNOWN_TEXT}</span>`;
}

// 渲染来源链区块；资产没有来源链登记时返回空串（不占详情版面）。
export function renderProvenanceChain(item, options = {}) {
    const nodes = provenanceNodes(item);
    if (!nodes.length) return '';
    const parts = nodes.map(node => (
        node.known
            ? renderKnownNode(node, isProvenanceNodeNavigable(node.kind, options))
            : renderUnknownNode(node)
    ));
    const body = parts.join('<span class="prov-arrow" aria-hidden="true" style="opacity:.5;">→</span>');
    return `<div class="detail-caption-card provenance-chain-card"><div class="detail-caption-head"><strong>来源链</strong></div><div class="detail-classification-body provenance-chain-body" style="flex-direction:row;flex-wrap:wrap;align-items:center;gap:6px;">${body}</div></div>`;
}

// 导航回调注册：宿主页面注入真实路由，测试注入 mock 回调；传非函数即清除。
// navigableKinds 为空表示不限制（测试 mock 场景）；数组表示仅列出类型有真实目标路由，其余节点标为不可点。
let provenanceNavigateHandler = null;
let provenanceNavigableKinds = null;

export function isProvenanceNodeNavigable(kind, options = {}) {
    const key = String(kind || '').trim();
    if (!key) return false;
    const explicit = options && Array.isArray(options.navigableKinds)
        ? new Set(nonEmptyStringList(options.navigableKinds))
        : null;
    const allowed = explicit || provenanceNavigableKinds;
    if (!allowed) return true;
    return allowed.has(key);
}

export function setProvenanceNavigateHandler(handler, options = {}) {
    provenanceNavigateHandler = typeof handler === 'function' ? handler : null;
    if (provenanceNavigateHandler && Array.isArray(options?.navigableKinds)) {
        provenanceNavigableKinds = new Set(nonEmptyStringList(options.navigableKinds));
    } else {
        provenanceNavigableKinds = null;
    }
}

export function getProvenanceNavigateHandler() {
    return provenanceNavigateHandler;
}

// 事件委托入口：命中已知且可导航节点时分发 (kind, id) 并返回 true；
// 未命中、未知节点、无目标路由节点或未注册回调一律返回 false，交回宿主继续处理。
export function handleProvenanceNodeClick(event) {
    const node = event?.target?.closest?.('[data-prov-kind]');
    if (!node) return false;
    const kind = node.getAttribute('data-prov-kind') || '';
    const id = node.getAttribute('data-prov-id') || '';
    if (!id || !isProvenanceNodeNavigable(kind)) return false;
    if (typeof provenanceNavigateHandler !== 'function') return false;
    provenanceNavigateHandler(kind, id);
    return true;
}
