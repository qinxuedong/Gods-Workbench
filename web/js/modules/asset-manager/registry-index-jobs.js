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

import {REGISTRY_INDEX_POLL_HIDDEN_MS, REGISTRY_INDEX_POLL_IDLE_VISIBLE_MS, REGISTRY_INDEX_POLL_VISIBLE_MS} from './registry-constants.js';
import {activeIndexJobState, inboxBadgeTimer, registryAutoPollTimer, registryAutoPollVisibilityBound, registryAutoPollVisibilityHandler, setActiveIndexJobState, setInboxBadgeTimer, setRegistryAutoPollDisposed, setRegistryAutoPollTimer, setRegistryAutoPollVisibilityBound, setRegistryAutoPollVisibilityHandler} from './registry-state-structure.js';

const REGISTRY_INDEX_ACTIVE_STATES = new Set(['queued', 'running']);
function normalizeIndexJobRecord(job){
    if(!job || typeof job !== 'object') return null;
    const id = String(job.job_id || job.id || '').trim();
    const status = String(job.status || '').trim().toLowerCase();
    const scannedRaw = job.result?.scanned ?? job.progress?.scanned ?? job.scanned ?? job.indexed_count ?? 0;
    const scanned = Number.isFinite(Number(scannedRaw)) ? Math.max(0, Number(scannedRaw)) : 0;
    const finishedAt = String(job.finished_at || job.updated_at || '');
    const version = Number.isFinite(Number(job.version)) ? Number(job.version) : 0;
    const roots = Array.isArray(job.roots)
        ? job.roots.map(item => String(item || '').trim()).filter(Boolean)
        : (Array.isArray(job.request?.roots) ? job.request.roots.map(item => String(item || '').trim()).filter(Boolean) : []);
    return {
        id,
        job_id: id,
        status,
        phase: String(job.phase || job.progress?.phase || ''),
        scanned,
        indexed_count: scanned,
        finished_at: finishedAt,
        version,
        roots,
        error_code: String(job.error_code || ''),
        sourceName: String(job.sourceName || job.name || '素材库'),
    };
}
function registryIndexPollIntervalMs(){
    if(typeof document !== 'undefined' && document.hidden) return REGISTRY_INDEX_POLL_HIDDEN_MS;
    return activeIndexJobState ? REGISTRY_INDEX_POLL_VISIBLE_MS : REGISTRY_INDEX_POLL_IDLE_VISIBLE_MS;
}
function clearActiveIndexJobState(jobId=''){
    if(!activeIndexJobState) return;
    if(jobId && activeIndexJobState.jobId && activeIndexJobState.jobId !== jobId) return;
    setActiveIndexJobState(null);
}
function stopRegistryAutomaticIndexPolling(){
    setRegistryAutoPollDisposed(true);
    clearTimeout(registryAutoPollTimer);
    setRegistryAutoPollTimer(0);
    clearInterval(inboxBadgeTimer);
    setInboxBadgeTimer(0);
    if(registryAutoPollVisibilityBound && registryAutoPollVisibilityHandler && typeof document !== 'undefined'){
        document.removeEventListener('visibilitychange', registryAutoPollVisibilityHandler);
        setRegistryAutoPollVisibilityBound(false);
        setRegistryAutoPollVisibilityHandler(null);
    }
}
function updateActiveIndexJobProgress(jobId, sourceName, status, scanned, stickyText=''){
    const normalizedStatus = String(status || '').trim().toLowerCase();
    if(!REGISTRY_INDEX_ACTIVE_STATES.has(normalizedStatus)) return;
    const prev = activeIndexJobState && (!jobId || activeIndexJobState.jobId === jobId) ? activeIndexJobState : null;
    const count = Math.max(0, Number(scanned || 0));
    const nextSticky = stickyText || `后台索引中：已扫描 ${count} 项`;
    setActiveIndexJobState({
        jobId: String(jobId || prev?.jobId || ''),
        sourceName: String(sourceName || prev?.sourceName || '素材库'),
        status: normalizedStatus,
        scanned: count,
        stickyText: nextSticky,
        lastFacetSyncAt: Number(prev?.lastFacetSyncAt || 0),
    });
}

export { REGISTRY_INDEX_ACTIVE_STATES, clearActiveIndexJobState, normalizeIndexJobRecord };
export { registryIndexPollIntervalMs, stopRegistryAutomaticIndexPolling, updateActiveIndexJobProgress };
