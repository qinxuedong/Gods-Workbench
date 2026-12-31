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

import { settingsState, RESOURCE_FOLDER_BLOCKED_POSIX_SEGMENTS, RESOURCE_FOLDER_BLOCKED_WIN_SEGMENTS, RESOURCE_FOLDER_DRIVE_ROOT_RE, RESOURCE_FOLDER_POSIX_ROOT_RE, RESOURCE_FOLDER_UNC_MACHINE_ROOT_RE, RESOURCE_FOLDER_USERS_SEGMENT } from './settings-state.js';
import { applyAllowedRootSettingsData, saveDirectoryPath } from './settings-roots-render.js';
import { openStorageSettings, renderGlobalDirectorySettings } from './settings-directory-browser.js';
import { DEFAULT_LOCAL_LIBRARY_NAME, apiJsonResponse, canManageAllowedRoots, directoryFieldInput, escapeAttr, escapeHtml, loadAssetAllowedRootPaths, loadRegistryPrincipal, refreshIcons, root, setStatus, storageCleanName, storageExtraDefaultName } from '../asset-manager.js';
import assetManagerApi from './api.js';
import assetManagerHttp from './http.js';
import { markAssetFloatingSurface } from './preview-lightbox.js';
import { pathCompareKey } from './path-utils.js';

function setWorkspaceSettingsState(patch={}){ settingsState.workspaceSettingsState = {...settingsState.workspaceSettingsState, ...patch}; }

function captureWorkspaceMappingForm(options={}){
    // 任何重绘之前先捕获完整表单；重绘后仍按捕获值回填，防止读到默认机器。
    const machineInput = document.getElementById('workspaceMapMachine');
    const pathInput = document.getElementById('workspaceMapPath');
    const patch = {};
    if(machineInput) patch.machine = String(machineInput.value || '').trim() || settingsState.workspaceSettingsState.machine;
    if(pathInput) patch.path = options.clearPath ? '' : String(pathInput.value || '').trim();
    if(Object.keys(patch).length) setWorkspaceSettingsState(patch);
    return {machine:settingsState.workspaceSettingsState.machine, path:settingsState.workspaceSettingsState.path};
}

function workspaceClientId(){
    try {
        let id = sessionStorage.getItem('gw_workspace_client_instance');
        if(!id){
            id = 'client_' + Math.random().toString(36).slice(2, 10);
            sessionStorage.setItem('gw_workspace_client_instance', id);
        }
        return id;
    } catch(_) { return 'client_local'; }
}

function workspaceErrorMessage(error){
    const code = String(error?.code || error?.detail?.code || '');
    const messages = {
        VERSION_CONFLICT:'工作区配置已更新，请重新读取后再提交',
        WORKSPACE_WRITE_CONFLICT:'另一个客户端正在写入工作区，请稍后重试',
        WORKSPACE_INCOMPATIBLE:'版本或授权不兼容，不能连接该 NAS 工作区',
        WORKSPACE_MAPPING_REQUIRED:'请先登记并核验一条共享路径映射',
        WORKSPACE_PATH_NOT_PERMITTED:'该目录未获服务端授权，需共享/授权给实际执行端',
        WORKSPACE_PATH_UNREACHABLE:'实际执行端无法访问该目录，需共享/授权或检查连接',
        WORKSPACE_WRITE_DENIED:'实际执行端无写权限，需共享/授权给执行端',
    };
    return messages[code] || String(error?.message || error?.detail?.message || '工作区操作失败，请重试');
}

function notifyWorkspaceChanged(){
    document.dispatchEvent(new CustomEvent('gw-workspace-changed', {detail:settingsState.workspaceSettingsState.snapshot}));
}

function applyWorkspaceSnapshot(snapshot){
    setWorkspaceSettingsState({
        snapshot:snapshot || null,
        loading:false,
        saving:false,
        error:'',
        target:String(snapshot?.active_workspace_id || '') === 'ws_nas_01' ? 'ws_nas_01' : 'ws_local_01',
    });
    notifyWorkspaceChanged();
}

function selectWorkspaceTarget(workspaceId){
    setWorkspaceSettingsState({target:String(workspaceId || 'ws_local_01'), error:''});
    renderGlobalDirectorySettings();
}

async function workspaceRequest(path, method='GET', payload=null){
    const options = {method, credentials:'same-origin'};
    if(payload){
        options.headers = {'Content-Type':'application/json'};
        options.body = JSON.stringify(payload);
    }
    return apiJsonResponse(assetManagerHttp.request(path, options));
}

async function loadWorkspaceSnapshot(options={}){
    if(settingsState.workspaceSettingsState.loading && !options.force) return;
    const generation = settingsState.workspaceSettingsState.generation;
    setWorkspaceSettingsState({loading:true, error:''});
    if(!options.silentRender) renderGlobalDirectorySettings();
    try {
        const snapshot = await workspaceRequest('/api/workspaces');
        if(generation !== settingsState.workspaceSettingsState.generation) return;
        applyWorkspaceSnapshot(snapshot);
        if(!options.silentRender) renderGlobalDirectorySettings();
    } catch(error) {
        if(generation !== settingsState.workspaceSettingsState.generation) return;
        setWorkspaceSettingsState({loading:false, error:workspaceErrorMessage(error)});
        if(!options.silentRender) renderGlobalDirectorySettings();
    }
}

async function switchWorkspace(workspaceId){
    const snapshot = settingsState.workspaceSettingsState.snapshot;
    if(settingsState.workspaceSettingsState.saving || !snapshot) return;
    const target = (snapshot.workspaces || []).find(item => item.workspace_id === workspaceId);
    if(!target) return;
    if(target.workspace_id !== snapshot.active_workspace_id){
        const confirmed = window.confirm(`确认切换到「${target.display_name}」？切换后当前客户端只向该工作区写入。`);
        if(!confirmed){ setStatus('已取消切换工作区'); return; }
    }
    const generation = settingsState.workspaceSettingsState.generation;
    setWorkspaceSettingsState({saving:true, error:''});
    renderGlobalDirectorySettings();
    setStatus('正在切换工作区…');
    try {
        const updated = await workspaceRequest('/api/workspaces/switch', 'POST', {
            workspace_id:target.workspace_id,
            expected_version:Number(snapshot.revision || 1),
            client_instance_id:workspaceClientId(),
        });
        if(generation !== settingsState.workspaceSettingsState.generation) return;
        applyWorkspaceSnapshot(updated);
        await loadAssetAllowedRootPaths();
        setStatus(`已切换到「${target.display_name}」`);
        renderGlobalDirectorySettings();
    } catch(error) {
        if(generation !== settingsState.workspaceSettingsState.generation) return;
        setWorkspaceSettingsState({saving:false, error:workspaceErrorMessage(error)});
        setStatus(workspaceErrorMessage(error));
        renderGlobalDirectorySettings();
    }
}

async function verifyWorkspaceMapping(){
    const form = captureWorkspaceMappingForm();
    const path = form.path;
    if(!path){ setStatus('请输入共享路径'); return; }
    const generation = settingsState.workspaceSettingsState.generation;
    setWorkspaceSettingsState({saving:true, error:'', machine:form.machine, path});
    renderGlobalDirectorySettings();
    setStatus('正在核验服务端执行端权限…');
    try {
        const result = await workspaceRequest('/api/workspaces/verify', 'POST', {
            access_path:path,
            execution_machine_id:form.machine,
            capability:'read_write',
        });
        if(generation !== settingsState.workspaceSettingsState.generation) return;
        setWorkspaceSettingsState({saving:false, error:''});
        const verifiedBy = String(result?.verified_by || '服务端执行上下文');
        const prefix = result?.status === 'verified' ? `服务端执行端可读写该路径（核验宿主：${verifiedBy}）` : '执行端核验未通过';
        setStatus(prefix);
        renderGlobalDirectorySettings();
    } catch(error) {
        if(generation !== settingsState.workspaceSettingsState.generation) return;
        const message = workspaceErrorMessage(error);
        setWorkspaceSettingsState({saving:false, error:message});
        setStatus(message);
        renderGlobalDirectorySettings();
    }
}

async function addWorkspaceMapping(){
    const snapshot = settingsState.workspaceSettingsState.snapshot;
    if(settingsState.workspaceSettingsState.saving || !snapshot) return;
    const form = captureWorkspaceMappingForm();
    const path = form.path;
    if(!path){ setStatus('请输入共享路径'); return; }
    const generation = settingsState.workspaceSettingsState.generation;
    const target = settingsState.workspaceSettingsState.target;
    setWorkspaceSettingsState({saving:true, error:'', machine:form.machine, path});
    renderGlobalDirectorySettings();
    setStatus('正在登记共享映射…');
    try {
        const updated = await workspaceRequest('/api/workspaces/mappings', 'POST', {
            access_path:path,
            execution_machine_id:form.machine,
            capability:'read_write',
            workspace_id:target,
            expected_version:Number(snapshot.revision || 1),
        });
        if(generation !== settingsState.workspaceSettingsState.generation) return;
        applyWorkspaceSnapshot(updated);
        const pathInput = document.getElementById('workspaceMapPath');
        if(pathInput) pathInput.value = '';
        setWorkspaceSettingsState({path:''});
        await loadAssetAllowedRootPaths();
        setStatus('共享映射已登记，未复制素材且未新增重复来源');
        renderGlobalDirectorySettings();
    } catch(error) {
        if(generation !== settingsState.workspaceSettingsState.generation) return;
        const message = workspaceErrorMessage(error);
        setWorkspaceSettingsState({saving:false, error:message, machine:form.machine, path});
        setStatus(message);
        renderGlobalDirectorySettings();
    }
}

function renderWorkspaceSettingsBody(){
    const snapshot = settingsState.workspaceSettingsState.snapshot;
    const busy = Boolean(settingsState.workspaceSettingsState.loading || settingsState.workspaceSettingsState.saving);
    const active = snapshot?.active_workspace_id || 'ws_local_01';
    const workspaces = snapshot?.workspaces || [];
    const activeLabel = workspaces.find(item => item.workspace_id === active)?.display_name || '独立本机工作区';
    const compatibility = snapshot?.compatibility || {status:'pending', detail:'兼容检查尚未读取'};
    const modeButtons = workspaces.map(item => `<button type="button" class="hw-btn ${settingsState.workspaceSettingsState.target === item.workspace_id ? 'hw-btn-gold' : ''}" data-workspace-mode="${escapeAttr(item.workspace_id)}" aria-pressed="${settingsState.workspaceSettingsState.target === item.workspace_id}" ${busy ? 'disabled' : ''}>${escapeHtml(item.display_name)}</button>`).join('');
    const mappings = (snapshot?.mappings || []).map(item => `<article class="allowed-root-row workspace-mapping-row" data-workspace-mapping="${escapeAttr(item.mapping_id)}"><div class="allowed-root-info"><strong>${escapeHtml(item.logical_source_id)}</strong><code title="共享路径">${escapeHtml(item.access_path)}</code><small>执行机器：${escapeHtml(item.execution_machine_id)} · 核验：${escapeHtml(item.verification?.status || 'pending')} · 核验宿主：${escapeHtml(item.verification?.verified_by || '服务端执行上下文')}</small></div></article>`).join('');
    return `<section class="asset-pref-section workspace-settings" data-workspace-settings aria-busy="${busy}">
        <div class="asset-pref-title"><i data-lucide="hard-drive"></i><span>工作区</span><small>${busy ? '正在处理…' : escapeHtml(activeLabel)}</small></div>
        <p class="board-settings-hint">默认使用独立本机工作区；安装本地后台不会自动加入 NAS。切换需确认，同一客户端只向当前工作区写入。</p>
        <div class="workspace-mode-switch" role="group" aria-label="工作区模式">${modeButtons}<button type="button" class="hw-btn hw-btn-gold" data-workspace-switch="${escapeAttr(settingsState.workspaceSettingsState.target)}" ${busy || settingsState.workspaceSettingsState.target === active ? 'disabled' : ''}>${busy ? '处理中…' : '切换工作区'}</button></div>
        <p class="board-settings-hint workspace-compat">兼容检查：${escapeHtml(compatibility.status === 'compatible' ? '已通过' : (String(compatibility.detail || '待接入').includes('QIN-626') ? '执行端兼容检查尚未完成，暂不可连接 NAS 工作区' : (compatibility.detail || '待接入')))}</p>
        <div class="allowed-root-add"><label class="storage-dir-row"><span>执行机器</span><div class="directory-input-row"><input id="workspaceMapMachine" value="${escapeAttr(settingsState.workspaceSettingsState.machine)}" autocomplete="off" ${busy ? 'disabled' : ''}></div></label><label class="storage-dir-row"><span>共享路径（服务端可解析）</span><div class="directory-input-row"><input id="workspaceMapPath" value="${escapeAttr(settingsState.workspaceSettingsState.path)}" autocomplete="off" placeholder="输入执行端可访问的资源文件夹" ${busy ? 'disabled' : ''}></div></label><div class="workspace-mapping-actions"><button type="button" class="hw-btn" data-workspace-map-verify ${busy ? 'disabled' : ''}>核验权限</button><button type="button" class="hw-btn hw-btn-gold" data-workspace-map-add ${busy ? 'disabled' : ''}>登记映射</button></div></div>
        ${settingsState.workspaceSettingsState.error ? `<p class="allowed-root-error" role="alert">${escapeHtml(settingsState.workspaceSettingsState.error)}</p>` : ''}
        <div class="allowed-root-list">${mappings || '<p class="directory-status">暂无共享映射</p>'}</div>
    </section>`;
}

function assetPathWithinAllowedRoot(path, rootPath){
    const candidate = pathCompareKey(path);
    const root = pathCompareKey(rootPath);
    return Boolean(candidate && root && (candidate === root || candidate.startsWith(`${root}/`)));
}

function confirmRestoreRemovedAllowedRoot(root){
    return new Promise(resolve => {
        const overlay = document.createElement('div');
        overlay.className = 'storage-settings-overlay root-restore-confirm-overlay';
        overlay.innerHTML = `<section class="board-source-modal" data-floating-content role="dialog" aria-modal="true" aria-labelledby="rootRestoreConfirmTitle">
            <header class="storage-settings-head"><div><strong id="rootRestoreConfirmTitle">旧根已移除，是否恢复？</strong><span>恢复后会继续创建资源库并重新扫描该目录。</span></div><button class="hw-btn" type="button" data-root-restore-cancel aria-label="关闭" title="关闭"><i data-lucide="x"></i></button></header>
            <p class="board-create-summary">${escapeHtml(root.path || '')}</p>
            <div class="board-create-actions"><button class="hw-btn" type="button" data-root-restore-cancel>取消</button><button class="hw-btn hw-btn-gold" type="button" data-root-restore-confirm>恢复并继续</button></div>
        </section>`;
        let finished = false;
        const close = confirmed => {
            if(finished) return;
            finished = true;
            //  M2：唯一的 false 路径就是用户取消恢复，记模块级取消记号供迁移分类消费。
            if(!confirmed) settingsState.lastAllowedRootRestoreCancelled = true;
            overlay.remove();
            resolve(Boolean(confirmed));
        };
        document.body.appendChild(overlay);
        markAssetFloatingSurface(overlay, {surface:'asset-root-restore-confirm', content:'[role="dialog"]', close:() => close(false)});
        overlay.addEventListener('click', event => {
            if(event.target.closest('[data-root-restore-cancel]')){ close(false); return; }
            if(event.target.closest('[data-root-restore-confirm]')) close(true);
        });
        refreshIcons();
    });
}

//  B4：与后端 normalize_directory_path 等价的只读绝对性谓词（只读预判/文案分类，后端仍是最终门禁）。
// 盘符+分隔符（X:\...）、UNC 机器名+共享名（\\host\\share...）、单分隔符起始（\x / /x）。
function isAbsoluteDirectoryPath(value){
    const v = String(value == null ? '' : value).trim();
    if(!v || /[\x00-\x1f]/.test(v)) return false;
    return /^[a-zA-Z]:[\\\/]/.test(v)
        || /^[\\\/]{2}[^\\\/]+[\\\/]+[^\\\/]+/.test(v)
        || /^\\[^\\]/.test(v)
        || /^\/[^\/]/.test(v);
}

function consumeAllowedRootRestoreCancelled(){
    const v = settingsState.lastAllowedRootRestoreCancelled;
    settingsState.lastAllowedRootRestoreCancelled = false;
    return v;
}

function describeResourceFolderPathRejection(path){
    // 词法判定作用于原始输入（先于后端 normalize 语义）：命中返回拒绝原因，
    // 未命中返回空串。双端同清单，测试逐条对齐。
    const value = String(path == null ? '' : path).trim();
    if(!value) return '路径为空';
    const unified = value.replace(/\//g, '\\');
    if(RESOURCE_FOLDER_DRIVE_ROOT_RE.test(value) || RESOURCE_FOLDER_DRIVE_ROOT_RE.test(unified)){
        return '盘符根目录不可添加为资源文件夹';
    }
    if(RESOURCE_FOLDER_UNC_MACHINE_ROOT_RE.test(unified)){
        return 'UNC 机器根不可添加为资源文件夹，请指定具体共享目录';
    }
    if(RESOURCE_FOLDER_POSIX_ROOT_RE.test(value)){
        return '文件系统根目录不可添加为资源文件夹';
    }
    let segments = null;
    if(/^\\\\/.test(unified)){
        segments = unified.slice(2).split('\\').filter(Boolean);
    } else if(/^[a-zA-Z]:/.test(unified)){
        segments = unified.slice(2).split('\\').filter(Boolean);
    } else if(/^\//.test(value)){
        segments = value.split('/').filter(Boolean);
    }
    if(segments === null) return '';
    // （审核 FIX_REQUIRED）：清单匹配前消解 `.`/`..` 点段；越界点段
    // 最终位置歧义，按拒绝处理（与 gw/core/storage.py 同规则）。
    const resolved = [];
    for(const seg of segments){
      if(seg === '.') continue;
      if(seg === '..'){
        if(!resolved.length) return `路径含越界点段，最终位置歧义，不可添加为资源文件夹：${value}`;
        resolved.pop();
        continue;
      }
      resolved.push(seg);
    }
    const lowered = resolved.map(seg => seg.toLowerCase());
    if(lowered.length && RESOURCE_FOLDER_BLOCKED_WIN_SEGMENTS.includes(lowered[0])){
        return `系统目录不可添加为资源文件夹：${value}`;
    }
    if(lowered.length && RESOURCE_FOLDER_BLOCKED_POSIX_SEGMENTS.includes(lowered[0])){
        return `系统目录不可添加为资源文件夹：${value}`;
    }
    if(lowered.length && lowered[0] === RESOURCE_FOLDER_USERS_SEGMENT && lowered.length <= 2){
        return `用户配置目录根不可添加为资源文件夹：${value}`;
    }
    return '';
}

async function ensureCreateLibraryPathAllowedRoot(path){
    //  清单命中即本地拒绝（不发任何请求），对管理员与非管理员
    // 统一生效；服务端三入口为最终门禁。
    const rejection = describeResourceFolderPathRejection(path);
    if(rejection){ const error = new Error(rejection); error.migrationCode = 'NOT_PERMITTED'; throw error; }
    await loadRegistryPrincipal();
    if(!canManageAllowedRoots()) return true;
    let restorationApprovedRootId = '';
    for(let attempt = 0; attempt < 2; attempt++){
        const snapshot = await apiJsonResponse(assetManagerHttp.request('/api/storage-settings/roots', {method:'GET', credentials:'same-origin'}));
        applyAllowedRootSettingsData(snapshot);
        if((snapshot.roots || []).some(root => root.active !== false && assetPathWithinAllowedRoot(path, root.path))) return true;
        const removedRoots = (snapshot.roots || [])
            .filter(root => root.active === false && assetPathWithinAllowedRoot(path, root.path))
            .sort((left, right) => pathCompareKey(right.path).length - pathCompareKey(left.path).length);
        const removedRoot = restorationApprovedRootId
            ? removedRoots.find(root => String(root.id) === restorationApprovedRootId)
            : removedRoots[0];
        if(restorationApprovedRootId && !removedRoot) { const error = new Error('资源文件夹授权配置已变化，请重新创建资源库'); error.migrationCode = 'ROOT_CONFIG_CHANGED'; throw error; }
        if(removedRoot){
            if(!restorationApprovedRootId){
                if(!await confirmRestoreRemovedAllowedRoot(removedRoot)) return false;
                restorationApprovedRootId = String(removedRoot.id);
            }
            try {
                const restored = await apiJsonResponse(assetManagerHttp.request(`/api/storage-settings/roots/${encodeURIComponent(removedRoot.id)}/restore`, {
                    method:'POST', credentials:'same-origin',
                    headers:{'Content-Type':'application/json'},
                    body:JSON.stringify({expected_version:Number(snapshot.revision || 1)}),
                }));
                applyAllowedRootSettingsData(restored);
                return true;
            } catch(error){
                if(attempt === 0 && ['ALLOWED_ROOT_ALREADY_ACTIVE','VERSION_CONFLICT'].includes(error.code)) continue;
                throw error;
            }
        }
        try {
            const updated = await apiJsonResponse(assetManagerHttp.request('/api/storage-settings/roots', {
                method:'POST', credentials:'same-origin',
                headers:{'Content-Type':'application/json'},
                body:JSON.stringify({path, expected_version:Number(snapshot.revision || 1)}),
            }));
            applyAllowedRootSettingsData(updated);
            return true;
        } catch(error){
            if(attempt === 0 && ['ALLOWED_ROOT_ALREADY_REGISTERED','VERSION_CONFLICT'].includes(error.code)) continue;
            throw error;
        }
    }
    { const error = new Error('资源文件夹授权配置已变化，请重新创建资源库'); error.migrationCode = 'ROOT_CONFIG_CHANGED'; throw error; }
}

function confirmRootAliasSuggestion(path, candidates, expectedVersion){
    return new Promise(resolve => {
        const overlay = document.createElement('div');
        overlay.className = 'storage-settings-overlay root-alias-confirm-overlay';
        const options = candidates.map(candidate => `<button class="hw-btn hw-btn-gold" type="button" data-root-alias-confirm="${escapeAttr(candidate.storage_root_id)}">确认绑定到「${escapeHtml(candidate.name || candidate.storage_root_id)}」</button>`).join('');
        overlay.innerHTML = `<section class="board-source-modal" data-floating-content role="dialog" aria-modal="true" aria-labelledby="rootAliasConfirmTitle">
            <header class="storage-settings-head"><div><strong id="rootAliasConfirmTitle">发现已登记素材路径</strong><span>请确认该路径是否为以下来源的另一种访问方式。</span></div><button class="hw-btn" type="button" data-root-alias-cancel data-root-alias-close aria-label="关闭" title="关闭"><i data-lucide="x"></i></button></header>
            <p class="board-create-summary">${escapeHtml(path)}</p>
            <div class="board-create-actions">${options}<button class="hw-btn" type="button" data-root-alias-cancel>取消</button></div>
        </section>`;
        document.body.appendChild(overlay);
        markAssetFloatingSurface(overlay, {surface:'asset-root-alias-confirm', content:'[role="dialog"]', close:() => { overlay.remove(); resolve(null); }});
        let finished = false;
        const close = value => {
            if(finished) return;
            finished = true;
            overlay.remove();
            resolve(value);
        };
        overlay.addEventListener('click', async event => {
            if(event.target.closest('[data-root-alias-cancel]')){ close(null); return; }
            const button = event.target.closest('[data-root-alias-confirm]');
            if(!button) return;
            const candidate = candidates.find(item => String(item.storage_root_id) === button.dataset.rootAliasConfirm);
            if(!candidate) return;
            button.disabled = true;
            try {
                const confirmation = await apiJsonResponse(assetManagerApi.confirmRootAlias({
                    path,
                    storage_root_id:candidate.storage_root_id,
                    expected_version:Number(expectedVersion),
                }));
                close({candidate, confirmation});
            } catch(err) {
                button.disabled = false;
                setStatus(err.message || '素材路径别名确认失败');
            }
        });
        refreshIcons();
    });
}

async function openAssetAiSettings(){
    await openStorageSettings('ai');
}

function storageNewExtraId(){ return `local_extra_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`; }

function normalizeLocalLibrariesFromSettings(data={}){
    const raw = Array.isArray(data.local_libraries) ? data.local_libraries : [];
    if(raw.length){
        return raw.map((lib, index) => ({
            id:String(lib.id || lib.kind || (index ? storageNewExtraId() : 'local')),
            kind:String(lib.kind || lib.id || (index ? storageNewExtraId() : 'local')),
            name:storageCleanName(lib.name, index ? storageExtraDefaultName(lib.path, index - 1) : DEFAULT_LOCAL_LIBRARY_NAME),
            path:String(lib.path || ''),
            builtin:Boolean(lib.builtin),
            legacyKind:String(lib.legacy_kind || '')
        }));
    }
    const names = data.local_library_names && typeof data.local_library_names === 'object' ? data.local_library_names : {};
    const extras = Array.isArray(data.extra_local_entries) && data.extra_local_entries.length
        ? data.extra_local_entries
        : (Array.isArray(data.extra_local_dirs) ? data.extra_local_dirs.map((path, index) => ({id:`local_extra_${index}`, kind:`local_extra_${index}`, path, name:storageExtraDefaultName(path, index)})) : []);
    return [
        {id:'local', kind:'local', name:storageCleanName(names.local, DEFAULT_LOCAL_LIBRARY_NAME), path:data.dirs?.local || '', builtin:true, legacyKind:''},
        ...extras.map((entry, index) => ({
            id:String(entry.id || entry.kind || `local_extra_${index}`),
            kind:String(entry.kind || entry.id || `local_extra_${index}`),
            name:storageCleanName(entry.name || names[entry.id] || names[entry.kind], storageExtraDefaultName(entry.path, index)),
            path:String(entry.path || entry || ''),
            builtin:false,
            legacyKind:`local_extra_${index}`
        }))
    ];
}

async function validateServerResourceDirectory(pathValue, options={}){
    const target = String(pathValue || '').trim();
    if(!target) throw new Error('请选择资源文件夹');
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 8000;
    let timedOut = false;
    const timer = controller ? setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs) : null; const onExternalAbort = () => controller?.abort();
    if(options.signal){
        if(options.signal.aborted){ if(timer) clearTimeout(timer); const e = new Error('已取消目录校验'); e.name = 'AbortError'; throw e; }
        options.signal.addEventListener?.('abort', onExternalAbort, {once:true});
    }
    try {
        const reqInit = {method:'GET', credentials:'same-origin'};
        if(controller) reqInit.signal = controller.signal;
        const response = await apiJsonResponse(assetManagerHttp.request('/api/storage-settings/browse?path=' + encodeURIComponent(target), reqInit));
        return String(response?.path || target);
    } catch(error){
        if(timedOut){ const timeoutErr = new Error('服务端目录校验超时（超过 8 秒），请重试'); timeoutErr.code = 'DIRECTORY_BROWSE_TIMEOUT'; throw timeoutErr; }
        throw error;
    } finally { if(timer) clearTimeout(timer); options.signal?.removeEventListener?.('abort', onExternalAbort); }
}

async function fillServerDirectoryFromNative(key, pathValue){
    // 选完文件夹即持久化：写入字段后立即保存，成功与失败都有状态反馈，不静默。
    const input = directoryFieldInput(key);
    if(input) input.value = pathValue;
    await saveDirectoryPath(key, pathValue);
}

export { setWorkspaceSettingsState, captureWorkspaceMappingForm, workspaceClientId, workspaceErrorMessage, notifyWorkspaceChanged, applyWorkspaceSnapshot, selectWorkspaceTarget, workspaceRequest, loadWorkspaceSnapshot, switchWorkspace, verifyWorkspaceMapping, addWorkspaceMapping, renderWorkspaceSettingsBody, assetPathWithinAllowedRoot, confirmRestoreRemovedAllowedRoot, isAbsoluteDirectoryPath, consumeAllowedRootRestoreCancelled, describeResourceFolderPathRejection, ensureCreateLibraryPathAllowedRoot, confirmRootAliasSuggestion, openAssetAiSettings, storageNewExtraId, normalizeLocalLibrariesFromSettings, validateServerResourceDirectory, fillServerDirectoryFromNative };
