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

import { apiJsonResponse, assetPreviewAllState, setAssetPreviewAllState, setStatus, storageSettingsState } from '../asset-manager.js';
import assetManagerHttp from './http.js';
import { renderStorageSettingsModal } from './settings-directory-browser.js';
import { refreshThumbnailCacheStats } from './settings-thumbnails.js';
function requestPreviewAllConfirm(mode='fill'){
    if(assetPreviewAllState.submitting) return;
    setAssetPreviewAllState({
        ...assetPreviewAllState,
        confirming:true,
        confirmMode: mode === 'rebuild' ? 'rebuild' : 'fill',
        deleteOpen:false,
        // 清掉上一次任务的结果行：新动作不该和旧的「失败 / 已重建」混在一起。
        job:null,
        error:'',
        notice:'',
    });
    renderStorageSettingsModal();
}

function cancelPreviewAllConfirm(){
    setAssetPreviewAllState({...assetPreviewAllState, confirming:false, confirmMode:'fill'});
    renderStorageSettingsModal();
}

async function startPreviewAllCache(){
    if(assetPreviewAllState.submitting) return;
    const mode = assetPreviewAllState.confirmMode === 'rebuild' ? 'rebuild' : 'fill';
    setAssetPreviewAllState({...assetPreviewAllState, confirming:false, confirmMode:'fill', submitting:true, error:'', notice:''});
    renderStorageSettingsModal();
    try {
        const accepted = await apiJsonResponse(assetManagerHttp.request('/api/asset-thumbnails/generate-background', {
            method:'POST', credentials:'same-origin', headers:{'Content-Type':'application/json'}, body:JSON.stringify({scope:'library', mode})
        }));
        const jobId = accepted.job_id || accepted.task?.id || '';
        const total = Number(accepted.total || accepted.task?.progress?.total || 0);
        setAssetPreviewAllState({
            ...assetPreviewAllState,
            submitting:false,
            job:{job_id:jobId, status:'running', mode, progress:{processed:0, total}, result:null},
            pollingJobId:jobId,
        });
        renderStorageSettingsModal();
        setStatus(`${mode === 'rebuild' ? '已开始重建' : '已开始缓存'}全库预览：共 ${total.toLocaleString('zh-CN')} 项，可继续使用资产中心`);
        if(jobId) window.setTimeout(() => void pollPreviewAllJob(jobId), 600);
    } catch(error){
        setAssetPreviewAllState({...assetPreviewAllState, submitting:false, error:`${error.code ? `${error.code}：` : ''}${error.message || '提交全库缓存失败'}`});
        renderStorageSettingsModal();
    }
}

async function pollPreviewAllJob(jobId){
    if(!jobId) return;
    try {
        const data = await apiJsonResponse(assetManagerHttp.request(`/api/asset-thumbnails/jobs/${encodeURIComponent(jobId)}`, {method:'GET', credentials:'same-origin'}));
        const task = data.task || {};
        const running = ['queued','running','paused'].includes(task.status);
        const previous = assetPreviewAllState.job;
        // 状态与进度都没变就别重建整个设置面板：整树替换会打断正在点的按钮。
        const unchanged = Boolean(previous
            && previous.status === task.status
            && Number(previous.progress?.processed || 0) === Number(task.progress?.processed || 0)
            && assetPreviewAllState.pollingJobId === (running ? jobId : ''));
        setAssetPreviewAllState({...assetPreviewAllState, job:{...task, result:task.result || null}, pollingJobId:running ? jobId : '', controlling:false});
        if(storageSettingsState.open && !unchanged) renderStorageSettingsModal();
        if(running){ window.setTimeout(() => void pollPreviewAllJob(jobId), 800); return; }
        if(task.status === 'succeeded'){
            const result = task.result || {};
            const cleared = Number(result.cleared || 0);
            const prefix = result.mode === 'rebuild' ? `预览缓存已重建${cleared ? `（清空 ${cleared} 个旧文件）` : ''}` : '全库预览缓存完成';
            const notice = `${prefix}：新增 ${Number(result.generated || 0)} 项，跳过 ${Number(result.skipped || 0)} 项，失败 ${Number(result.failed || 0)} 项，耗时 ${Number(result.elapsed_seconds || 0)} 秒`;
            setAssetPreviewAllState({...assetPreviewAllState, notice, error:''});
            setStatus(notice);
            // 任务结束后缓存覆盖变了，重取统计让按钮在【全部缓存】/【重建缓存】之间切换。
            void refreshThumbnailCacheStats();
        } else if(task.status === 'cancelled'){
            const result = task.result || {};
            const notice = `已取消：完成 ${Number(result.processed || 0)}/${Number(result.total || 0)} 项，已生成 ${Number(result.generated || 0)} 项，失败 ${Number(result.failed || 0)} 项`;
            setAssetPreviewAllState({...assetPreviewAllState, notice, error:''});
            setStatus(notice);
            void refreshThumbnailCacheStats();
        } else {
            const message = task.error || '全库缓存失败';
            setAssetPreviewAllState({...assetPreviewAllState, error:message});
            setStatus(`全库预览缓存失败：${message}`);
        }
        if(storageSettingsState.open) renderStorageSettingsModal();
    } catch(error){
        if([401,403,404].includes(error.status)){
            setAssetPreviewAllState({...assetPreviewAllState, pollingJobId:'', error:error.message || '缓存任务不可读取'});
            if(storageSettingsState.open) renderStorageSettingsModal();
            return;
        }
        window.setTimeout(() => void pollPreviewAllJob(jobId), 1500);
    }
}

async function controlPreviewAllJob(action){
    const jobId = assetPreviewAllState.job?.job_id || assetPreviewAllState.pollingJobId;
    if(!jobId || assetPreviewAllState.controlling) return;
    setAssetPreviewAllState({...assetPreviewAllState, controlling:true, error:''});
    if(storageSettingsState.open) renderStorageSettingsModal();
    try {
        const data = await apiJsonResponse(assetManagerHttp.request(`/api/asset-thumbnails/jobs/${encodeURIComponent(jobId)}/control`, {
            method:'POST',
            credentials:'same-origin',
            headers:{'Content-Type':'application/json'},
            body:JSON.stringify({action}),
        }));
        const task = data.task || {};
        const active = ['queued','running','paused'].includes(task.status);
        setAssetPreviewAllState({
            ...assetPreviewAllState,
            controlling:false,
            job:{...task, result:task.result || null},
            pollingJobId:active ? jobId : '',
            error:'',
        });
        if(action === 'cancel') setStatus('已请求取消，正在收尾当前批次…');
        if(action === 'pause') setStatus('已暂停全库预览缓存');
        if(action === 'resume') setStatus('已继续全库预览缓存');
        if(storageSettingsState.open) renderStorageSettingsModal();
        // 轮询链每 800ms 自我调度一次，且 paused 仍算活动态，这里不重复起链。
        if(!active) void refreshThumbnailCacheStats();
    } catch(error){
        setAssetPreviewAllState({
            ...assetPreviewAllState,
            controlling:false,
            error:error.message || '任务操作失败',
        });
        if(storageSettingsState.open) renderStorageSettingsModal();
    }
}

export { requestPreviewAllConfirm, cancelPreviewAllConfirm, startPreviewAllCache, pollPreviewAllJob, controlPreviewAllJob };
