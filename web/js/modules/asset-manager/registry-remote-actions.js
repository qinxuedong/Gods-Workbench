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

import assetManagerApi from './api.js';
import {normalizeRegistryAsset} from './registry-filters-group.js';
import {apiJsonResponse, reportRegistryWriteRefreshFailure, setStatus} from './registry-filters-tree.js';
import {render} from './registry-filters-virtual.js';
import {selectedRegistryAssetId, setRegistryDetail, setSelectedRegistryAssetId} from './registry-state-group.js';
import {refreshRegistryBootstrapTracked} from './registry-tree-rack.js';

function registryRemoteKind(url){
    const clean = String(url || '').toLowerCase().split('?')[0].split('#')[0];
    if(/\.(mp4|webm|mov|m4v|avi|mkv)$/.test(clean)) return 'video';
    if(/\.(mp3|wav|m4a|aac|ogg|flac)$/.test(clean)) return 'audio';
    if(/\.(json|zip)$/.test(clean)) return 'workflow';
    if(/\.(md|markdown|txt|pdf)$/.test(clean)) return 'document';
    return 'image';
}
async function deleteRegistryRemoteAsset(id){
    if(!id || !confirm('确认删除这个公网 URL 资产？')) return;
    await apiJsonResponse(assetManagerApi.deleteRegistryRemoteAsset(id));
    setSelectedRegistryAssetId('');
    setRegistryDetail(null);

    try {
        await refreshRegistryBootstrapTracked();
    } catch(error){
        reportRegistryWriteRefreshFailure('公网 URL 已删除，但列表刷新失败', error);
        return;
    }
    render();
    setStatus('公网 URL 资产已删除');
}
async function createRegistryRemoteAsset(){
    const value = window.prompt('添加公网 URL 素材\n可填写“名称 + 换行 + URL”，或只填写 URL', 'https://');
    if(value === null) return;
    const lines = String(value || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const urlIndex = lines.findIndex(line => /^https?:\/\//i.test(line));
    if(urlIndex < 0){ setStatus('请输入有效的 http(s) URL'); return; }
    const url = lines[urlIndex];
    const name = lines.find((line, index) => index !== urlIndex) || '';
    const data = await apiJsonResponse(assetManagerApi.createRegistryRemoteAsset({url,name,kind:registryRemoteKind(url)}));

    // 也不能被终态观察 promise 吞掉。refreshRegistryBootstrapTracked 返回原始请求，
    // 这里显式接住并提示「已写入但刷新失败」，避免旧列表 + 成功文案误导用户。
    try {
        await refreshRegistryBootstrapTracked();
    } catch(error){
        reportRegistryWriteRefreshFailure('公网 URL 已写入，但列表刷新失败', error);
        return;
    }
    setSelectedRegistryAssetId(data.asset?.id || selectedRegistryAssetId);
    setRegistryDetail(data.asset ? normalizeRegistryAsset(data.asset) : null);
    render();
    setStatus('公网 URL 已加入统一资产中心');
}

export { createRegistryRemoteAsset, deleteRegistryRemoteAsset };
