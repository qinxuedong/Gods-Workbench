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

import { PROJECT_DIRECTORY_TEMPLATE_FILE_SUFFIXES, PROJECT_DIRECTORY_TEMPLATE_RESERVED_NAMES, PROJECT_DIRECTORY_TEMPLATE_TYPES, apiJsonResponse, canManageProjectWorkspaceSettings, escapeAttr, escapeHtml, projectDirectoryTemplateManagerState, refreshIcons, root, setProjectDirectoryTemplateManagerState, setStatus } from '../asset-manager.js';
import assetManagerApi from './api.js';
import { markAssetFloatingSurface } from './preview-lightbox.js';
function projectDirectoryTemplateSafePath(value){
    const raw = String(value || '').trim().replaceAll('\\', '/');
    if(!raw || raw.startsWith('/') || /^[A-Za-z]:\//.test(raw)) return '';
    const parts = raw.split('/');
    if(!parts.length || parts.length > 32) return '';
    for(const part of parts){
        if(!part || part !== part.trim() || part === '.' || part === '..' || part.length > 120 || part.endsWith(' ') || part.endsWith('.') || /[<>:"|?*\u0000]/.test(part)) return '';
        const stem = part.split('.', 1)[0].toLocaleLowerCase();
        const suffixIndex = part.lastIndexOf('.');
        const suffix = suffixIndex > 0 ? part.slice(suffixIndex).toLocaleLowerCase() : '';
        if(PROJECT_DIRECTORY_TEMPLATE_RESERVED_NAMES.has(stem) || PROJECT_DIRECTORY_TEMPLATE_FILE_SUFFIXES.has(suffix)) return '';
    }
    const normalized = parts.join('/');
    if(normalized.length > 500) return '';
    return normalized;
}

function projectDirectoryTemplatePaths(tree){
    const values = Array.isArray(tree) ? tree : (Array.isArray(tree?.folders) ? tree.folders : []);
    return [...new Set(values.map(projectDirectoryTemplateSafePath).filter(Boolean))];
}

function normalizeProjectDirectoryTemplate(value={}){
    const id = String(value.id || '').trim();
    if(!id) return null;
    const directoryTree = Array.isArray(value.directory_tree) ? value.directory_tree : (Array.isArray(value.folders) ? value.folders : []);
    const paths = projectDirectoryTemplatePaths(directoryTree);
    const projectType = PROJECT_DIRECTORY_TEMPLATE_TYPES.some(item => item.id === value.project_type) ? value.project_type : 'other';
    const defaultRevision = Number(value.default_revision);
    const mapping = value.slot_mapping && typeof value.slot_mapping === 'object' && !Array.isArray(value.slot_mapping)
        ? value.slot_mapping
        : {};
    return {
        id,
        name:String(value.name || '未命名目录模板').trim() || '未命名目录模板',
        project_type:projectType,
        version:Number(value.version || 0),
        default_revision:Number.isInteger(defaultRevision) && defaultRevision > 0 ? defaultRevision : null,
        is_default:Boolean(value.is_default),
        usage_count:Math.max(0, Number(value.usage_count || 0)),
        is_used:Boolean(value.is_used) || Number(value.usage_count || 0) > 0,
        is_archived:Boolean(value.is_archived),
        folder_count:Math.max(paths.length, Number(value.folder_count || 0)),
        directory_tree:paths,
        slot_mapping:mapping,
    };
}

function applyProjectDirectoryTemplates(payload={}){
    const templates = (Array.isArray(payload.templates) ? payload.templates : [])
        .map(normalizeProjectDirectoryTemplate)
        .filter(Boolean);
    projectDirectoryTemplateManagerState.templates = templates;
    if(Number.isFinite(Number(payload.revision))) projectDirectoryTemplateManagerState.revision = Number(payload.revision);
    if(projectDirectoryTemplateManagerState.selectedId && !templates.some(item => item.id === projectDirectoryTemplateManagerState.selectedId)){
        projectDirectoryTemplateManagerState.selectedId = '';
        projectDirectoryTemplateManagerState.editor = null;
    }
    if(!projectDirectoryTemplateManagerState.selectedId && templates.length){
        const preferred = templates.find(item => item.is_default && item.project_type === 'other') || templates.find(item => item.is_default) || templates[0];
        projectDirectoryTemplateManagerState.selectedId = preferred.id;
        projectDirectoryTemplateManagerState.editor = projectDirectoryTemplateDraft(preferred);
    }
}

function projectDirectoryTemplateDraftKey(draft={}){
    return JSON.stringify({
        name:String(draft.name || '').trim(),
        project_type:String(draft.project_type || 'other'),
        directory_tree_text:String(draft.directory_tree_text || '').replace(/\r\n/g, '\n').trim(),
        slot_mapping_text:String(draft.slot_mapping_text || '').replace(/\r\n/g, '\n').trim(),
    });
}

function projectDirectoryTemplateDraft(template=null, options={}){
    const paths = projectDirectoryTemplatePaths(template?.directory_tree || []);
    const copied = Boolean(options.copy);
    const created = Boolean(options.create);
    const sourceName = String(template?.name || '').trim();
    const draft = {
        id:copied || created ? '' : String(template?.id || ''),
        version:copied || created ? 0 : Number(template?.version || 0),
        name:created ? '新建目录模板' : (copied ? `${sourceName || '目录模板'} 副本` : (sourceName || '未命名目录模板')),
        project_type:PROJECT_DIRECTORY_TEMPLATE_TYPES.some(item => item.id === template?.project_type) ? template.project_type : 'other',
        is_default:Boolean(template?.is_default),
        is_used:copied || created ? false : Boolean(template?.is_used),
        usage_count:copied || created ? 0 : Math.max(0, Number(template?.usage_count || 0)),
        is_archived:copied || created ? false : Boolean(template?.is_archived),
        directory_tree_text:paths.join('\n'),
        slot_mapping_text:JSON.stringify(template?.slot_mapping && typeof template.slot_mapping === 'object' ? template.slot_mapping : {}, null, 2),
        dirty:copied || created,
        isNew:copied || created,
    };
    draft.baseline = projectDirectoryTemplateDraftKey(draft);
    return draft;
}

function projectDirectoryTemplateFallbackDraft(){
    const templates = projectDirectoryTemplateManagerState.templates || [];
    const generic = templates.find(item => item.project_type === 'other' && item.is_default)
        || templates.find(item => item.project_type === 'other')
        || templates.find(item => item.is_default)
        || templates[0]
        || {project_type:'other', directory_tree:['01_项目资料','02_资产','03_制作','04_交付','99_临时'], slot_mapping:{fallback:'99_临时'}, name:'通用制作'};
    return projectDirectoryTemplateDraft(generic, {copy:true});
}

function syncProjectDirectoryTemplateDraft(){
    const draft = projectDirectoryTemplateManagerState.editor;
    const overlay = document.getElementById('projectDirectoryTemplateSheetOverlay');
    if(!draft || !overlay) return draft;
    const name = overlay.querySelector('#projectDirectoryTemplateName');
    const projectType = overlay.querySelector('#projectDirectoryTemplateType');
    const directoryTree = overlay.querySelector('#projectDirectoryTemplateTree');
    const slotMapping = overlay.querySelector('#projectDirectoryTemplateMapping');
    if(name) draft.name = name.value;
    if(projectType) draft.project_type = projectType.value;
    if(directoryTree) draft.directory_tree_text = directoryTree.value;
    if(slotMapping) draft.slot_mapping_text = slotMapping.value;
    draft.dirty = draft.isNew || projectDirectoryTemplateDraftKey(draft) !== draft.baseline;
    return draft;
}

function parseProjectDirectoryTemplatePaths(value){
    const rawPaths = String(value || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const paths = rawPaths.map(projectDirectoryTemplateSafePath);
    if(!rawPaths.length) throw new Error('至少保留一个相对目录');
    if(paths.some((path, index) => !path || path !== rawPaths[index].replaceAll('\\', '/'))){
        throw new Error('目录只能使用受控相对路径，不能包含盘符、绝对路径或路径穿越');
    }
    if(new Set(paths.map(path => path.toLocaleLowerCase())).size !== paths.length) throw new Error('目录树中存在重复目录');
    return paths;
}

function parseProjectDirectoryTemplateSlotMapping(value, paths){
    const raw = String(value || '').trim();
    if(!raw) return {};
    let mapping;
    try { mapping = JSON.parse(raw); }
    catch(_) { throw new Error('素材槽位映射必须是 JSON 对象'); }
    if(!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) throw new Error('素材槽位映射必须是 JSON 对象');
    const available = new Set(paths);
    const normalizedSlots = new Set();
    Object.entries(mapping).forEach(([slot, path]) => {
        const normalizedSlot = String(slot || '').trim().toLocaleLowerCase();
        if(!/^[A-Za-z0-9_.:-]{1,80}$/.test(normalizedSlot) || normalizedSlots.has(normalizedSlot) || typeof path !== 'string' || !available.has(projectDirectoryTemplateSafePath(path))){
            throw new Error('素材槽位映射只能指向当前模板中的相对目录');
        }
        normalizedSlots.add(normalizedSlot);
    });
    return mapping;
}

function projectDirectoryTemplateTreeMarkup(paths=[]){
    const root = {children:Object.create(null)};
    paths.forEach(path => {
        let node = root;
        path.split('/').forEach(part => {
            node.children[part] ||= {children:Object.create(null)};
            node = node.children[part];
        });
    });
    const renderChildren = node => {
        const entries = Object.entries(node.children);
        return entries.length ? `<ul role="group">${entries.map(([name, child]) => `<li role="treeitem"><span>${escapeHtml(name)}</span>${renderChildren(child)}</li>`).join('')}</ul>` : '';
    };
    return paths.length ? `<div class="project-directory-template-manager-tree" role="tree" aria-readonly="true">${renderChildren(root)}</div>` : '<p class="project-directory-template-manager-empty">尚未声明目录。</p>';
}

async function loadProjectDirectoryTemplatesForManager(){
    if(!canManageProjectWorkspaceSettings()) return;
    setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, loading:true, error:''});
    renderProjectDirectoryTemplateManagerSheet();
    try {
        applyProjectDirectoryTemplates(await apiJsonResponse(assetManagerApi.getProjectDirectoryTemplates()));
    } catch(error) {
        setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, error:error.message || '目录模板读取失败'});
    } finally {
        setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, loading:false});
        renderProjectDirectoryTemplateManagerSheet();
    }
}

function chooseProjectDirectoryTemplate(templateId){
    const template = projectDirectoryTemplateManagerState.templates.find(item => item.id === String(templateId || ''));
    if(!template) return;
    setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, selectedId:template.id, editor:projectDirectoryTemplateDraft(template), pendingAction:null, archiveId:''});
    renderProjectDirectoryTemplateManagerSheet();
}

function runProjectDirectoryTemplatePendingAction(action){
    if(!action) return;
    if(action.kind === 'close') return closeProjectDirectoryTemplateManagerSheet(true);
    if(action.kind === 'select') return chooseProjectDirectoryTemplate(action.templateId);
    if(action.kind === 'new'){
        const draft = projectDirectoryTemplateFallbackDraft();
        setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, selectedId:'', editor:draft, pendingAction:null, archiveId:''});
        return renderProjectDirectoryTemplateManagerSheet();
    }
    if(action.kind === 'copy'){
        const source = projectDirectoryTemplateManagerState.templates.find(item => item.id === action.templateId);
        if(!source) return;
        setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, selectedId:'', editor:projectDirectoryTemplateDraft(source, {copy:true}), pendingAction:null, archiveId:''});
        return renderProjectDirectoryTemplateManagerSheet();
    }
}

function requestProjectDirectoryTemplatePendingAction(action){
    syncProjectDirectoryTemplateDraft();
    if(projectDirectoryTemplateManagerState.editor?.dirty){
        setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, pendingAction:action});
        renderProjectDirectoryTemplateManagerSheet();
        return;
    }
    runProjectDirectoryTemplatePendingAction(action);
}

function closeProjectDirectoryTemplateManagerSheet(force=false){
    if(!force){
        syncProjectDirectoryTemplateDraft();
        if(projectDirectoryTemplateManagerState.editor?.dirty){
            setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, pendingAction:{kind:'close'}});
            renderProjectDirectoryTemplateManagerSheet();
            return;
        }
    }
    document.getElementById('projectDirectoryTemplateSheetOverlay')?.remove();
    const returnFocus = projectDirectoryTemplateManagerState.returnFocus;
    setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, open:false, pendingAction:null, archiveId:'', returnFocus:null});
    if(returnFocus?.isConnected) requestAnimationFrame(() => returnFocus.focus());
}

function renderProjectDirectoryTemplateEditor(){
    const draft = projectDirectoryTemplateManagerState.editor;
    if(!draft) return '<div class="project-directory-template-manager-empty"><i data-lucide="folder-plus"></i><strong>选择一个目录模板</strong><span>可复制系统模板后再调整目录树。</span></div>';
    const isExisting = Boolean(draft.id);
    const isUsed = Boolean(draft.is_used);
    const isArchived = Boolean(draft.is_archived);
    const mutationDisabled = isUsed || isArchived || projectDirectoryTemplateManagerState.saving;
    const archiveConfirm = projectDirectoryTemplateManagerState.archiveId === draft.id;
    return `<div class="project-directory-template-editor" data-project-directory-template-editor>
        <div class="project-directory-template-editor-head"><div><h3>${isExisting ? '编辑目录模板' : '新建目录模板'}</h3><p>${isArchived ? '此模板已归档，不会用于新项目。可复制为新模板后再调整。' : (isUsed ? `已有 ${Number(draft.usage_count || 0)} 个项目使用此模板，不能再修改或设为默认。可复制后调整，或归档以停止后续使用。` : (isExisting ? '模板修改只影响之后新建的项目，不会修改历史工作区。' : '新模板默认复制通用制作模板的目录与槽位映射。'))}</p></div>${draft.dirty ? '<span class="project-directory-template-dirty">未保存</span>' : ''}</div>
        <div class="project-directory-template-editor-grid">
            <label><span>模板名称</span><input id="projectDirectoryTemplateName" maxlength="120" value="${escapeAttr(draft.name)}" autocomplete="off" ${mutationDisabled ? 'disabled' : ''}></label>
            <label><span>适用类型</span><select id="projectDirectoryTemplateType" ${mutationDisabled ? 'disabled' : ''}>${PROJECT_DIRECTORY_TEMPLATE_TYPES.map(item => `<option value="${item.id}" ${item.id === draft.project_type ? 'selected' : ''}>${item.label}</option>`).join('')}</select></label>
            <label class="project-directory-template-editor-wide"><span>目录树</span><textarea id="projectDirectoryTemplateTree" rows="11" spellcheck="false" aria-describedby="projectDirectoryTemplateTreeHint" ${mutationDisabled ? 'disabled' : ''}>${escapeHtml(draft.directory_tree_text)}</textarea><small id="projectDirectoryTemplateTreeHint">每行一个相对目录，例如：<code>03_资产/01_角色</code>。不能填写绝对路径或 <code>..</code>。</small></label>
            <label class="project-directory-template-editor-wide"><span>素材槽位映射（可选 JSON）</span><textarea id="projectDirectoryTemplateMapping" rows="7" spellcheck="false" ${mutationDisabled ? 'disabled' : ''}>${escapeHtml(draft.slot_mapping_text)}</textarea><small>每个映射值必须指向上方已声明目录。未映射素材由服务端落入受控 fallback 目录。</small></label>
        </div>
        <div class="project-directory-template-editor-preview"><header><strong>目录预览</strong><span>${projectDirectoryTemplatePaths(draft.directory_tree_text.split(/\r?\n/)).length} 个有效目录</span></header>${projectDirectoryTemplateTreeMarkup(projectDirectoryTemplatePaths(draft.directory_tree_text.split(/\r?\n/)))}</div>
        ${projectDirectoryTemplateManagerState.error ? `<div class="project-directory-template-manager-error" role="alert">${escapeHtml(projectDirectoryTemplateManagerState.error)}</div>` : ''}
        ${archiveConfirm ? `<div class="project-directory-template-archive-confirm" role="alert"><span>归档后，新项目不再可选择该模板；已有项目不会变化。</span><div><button class="hw-btn" type="button" data-project-directory-template-archive-cancel>取消</button><button class="hw-btn hw-btn-danger" type="button" data-project-directory-template-archive-confirm>确认归档</button></div></div>` : ''}
        <footer><div>${isExisting ? `<button class="hw-btn" type="button" data-project-directory-template-copy="${escapeAttr(draft.id)}"><i data-lucide="copy"></i><span>复制模板</span></button>${draft.is_default || isUsed || isArchived ? '' : `<button class="hw-btn" type="button" data-project-directory-template-default="${escapeAttr(draft.id)}" ${draft.dirty || projectDirectoryTemplateManagerState.saving ? 'disabled' : ''}><i data-lucide="star"></i><span>设为默认</span></button>`}${isArchived ? '' : `<button class="hw-btn hw-btn-danger" type="button" data-project-directory-template-archive="${escapeAttr(draft.id)}" ${draft.dirty || projectDirectoryTemplateManagerState.saving ? 'disabled' : ''}><i data-lucide="archive"></i><span>归档</span></button>`}` : ''}</div><button class="hw-btn hw-btn-gold" type="button" data-project-directory-template-save ${mutationDisabled ? 'disabled' : ''}><i data-lucide="${projectDirectoryTemplateManagerState.saving ? 'loader-2' : 'save'}"></i><span>${projectDirectoryTemplateManagerState.saving ? '正在保存…' : '保存模板'}</span></button></footer>
    </div>`;
}

function renderProjectDirectoryTemplateManagerSheet(){
    if(!projectDirectoryTemplateManagerState.open) return;
    let overlay = document.getElementById('projectDirectoryTemplateSheetOverlay');
    if(!overlay){
        overlay = document.createElement('div');
        overlay.id = 'projectDirectoryTemplateSheetOverlay';
        overlay.className = 'storage-settings-overlay project-directory-template-sheet-overlay';
        document.body.appendChild(overlay);
    }
    const activeId = String(overlay.contains(document.activeElement) ? document.activeElement?.id || '' : '');
    const templates = projectDirectoryTemplateManagerState.templates || [];
    const rows = projectDirectoryTemplateManagerState.loading
        ? '<div class="project-directory-template-manager-loading"><i data-lucide="loader-2"></i><span>正在读取目录模板…</span></div>'
        : (templates.length ? templates.map(template => `<button type="button" class="project-directory-template-list-row ${template.id === projectDirectoryTemplateManagerState.selectedId ? 'is-selected' : ''}" data-project-directory-template-select="${escapeAttr(template.id)}" aria-current="${template.id === projectDirectoryTemplateManagerState.selectedId ? 'true' : 'false'}"><span><strong>${escapeHtml(template.name)}</strong><small>${PROJECT_DIRECTORY_TEMPLATE_TYPES.find(item => item.id === template.project_type)?.label || '其他'} · ${Number(template.folder_count || 0)} 个目录${template.is_archived ? ' · 已归档' : ''}</small></span>${template.is_default ? '<em>默认</em>' : ''}</button>`).join('') : '<div class="project-directory-template-manager-empty"><strong>暂无可用模板</strong><span>可从通用制作模板创建一份。</span></div>');
    const pending = projectDirectoryTemplateManagerState.pendingAction;
    overlay.innerHTML = `<section class="project-directory-template-sheet" data-floating-content role="dialog" aria-modal="true" aria-labelledby="projectDirectoryTemplateSheetTitle">
        <header class="project-directory-template-sheet-head"><div><strong id="projectDirectoryTemplateSheetTitle">项目目录模板</strong><span>模板仅用于之后新建的项目，不展示或推断项目实际工作路径。</span></div><button type="button" data-project-directory-template-manager-close aria-label="关闭" ${projectDirectoryTemplateManagerState.saving ? 'disabled' : ''}><i data-lucide="x"></i></button></header>
        ${pending ? `<div class="project-directory-template-discard-confirm" role="alert"><span>当前模板有未保存修改。</span><div><button class="hw-btn" type="button" data-project-directory-template-discard-cancel>继续编辑</button><button class="hw-btn hw-btn-danger" type="button" data-project-directory-template-discard-confirm>放弃修改</button></div></div>` : ''}
        <div class="project-directory-template-sheet-body"><aside><div class="project-directory-template-list-head"><strong>模板库</strong><button class="hw-btn hw-btn-icon" type="button" data-project-directory-template-new aria-label="新建目录模板" title="新建目录模板"><i data-lucide="plus"></i></button></div><div class="project-directory-template-list">${rows}</div></aside><main>${renderProjectDirectoryTemplateEditor()}</main></div>
    </section>`;
    markAssetFloatingSurface(overlay, {surface:'asset-project-directory-template-manager', content:'.project-directory-template-sheet', close:closeProjectDirectoryTemplateManagerSheet, trigger:projectDirectoryTemplateManagerState.returnFocus, parent:'#storageSettingsOverlay'});
    refreshIcons();
    requestAnimationFrame(() => {
        if(!projectDirectoryTemplateManagerState.open) return;
        const focus = activeId ? overlay.querySelector(`#${CSS.escape(activeId)}`) : overlay.querySelector('[data-project-directory-template-manager-close]');
        focus?.focus();
    });
}

async function openProjectDirectoryTemplateManagerSheet(){
    if(!canManageProjectWorkspaceSettings()){
        setStatus('仅管理员可以管理项目工作区目录模板');
        return;
    }
    if(!projectDirectoryTemplateManagerState.open){
        setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, open:true, returnFocus:document.activeElement instanceof HTMLElement ? document.activeElement : null, error:'', pendingAction:null, archiveId:''});
    }
    await loadProjectDirectoryTemplatesForManager();
}

async function saveProjectDirectoryTemplate(){
    const draft = syncProjectDirectoryTemplateDraft();
    if(!draft || projectDirectoryTemplateManagerState.saving) return;
    const name = String(draft.name || '').trim();
    if(!name) throw new Error('请输入模板名称');
    const directoryTree = parseProjectDirectoryTemplatePaths(draft.directory_tree_text);
    const slotMapping = parseProjectDirectoryTemplateSlotMapping(draft.slot_mapping_text, directoryTree);
    const payload = {name, project_type:draft.project_type, directory_tree:directoryTree, slot_mapping:slotMapping};
    if(draft.id) payload.expected_version = Number(draft.version || 0);
    setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, saving:true, error:''});
    renderProjectDirectoryTemplateManagerSheet();
    try {
        const response = draft.id
            ? await apiJsonResponse(assetManagerApi.updateProjectDirectoryTemplate(draft.id, payload))
            : await apiJsonResponse(assetManagerApi.createProjectDirectoryTemplate(payload));
        const updated = normalizeProjectDirectoryTemplate(response.template || response);
        await loadProjectDirectoryTemplatesForManager();
        if(updated) chooseProjectDirectoryTemplate(updated.id);
        setStatus('项目目录模板已保存');
    } catch(error) {
        setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, error:error.message || '保存目录模板失败'});
        throw error;
    } finally {
        setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, saving:false});
        renderProjectDirectoryTemplateManagerSheet();
    }
}

async function setProjectDirectoryTemplateDefault(templateId){
    const template = projectDirectoryTemplateManagerState.templates.find(item => item.id === String(templateId || ''));
    if(!template || projectDirectoryTemplateManagerState.saving) return;
    setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, saving:true, error:''});
    renderProjectDirectoryTemplateManagerSheet();
    try {
        const expectedVersion = Number(template.version);
        if(!Number.isInteger(expectedVersion) || expectedVersion < 1) throw new Error('目录模板版本无效，请重新读取');
        const payload = {expected_version:expectedVersion};
        await apiJsonResponse(assetManagerApi.setDefaultProjectDirectoryTemplate(template.id, payload));
        await loadProjectDirectoryTemplatesForManager();
        chooseProjectDirectoryTemplate(template.id);
        setStatus('已更新默认目录模板');
    } catch(error) {
        setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, error:error.message || '更新默认模板失败'});
        throw error;
    } finally {
        setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, saving:false});
        renderProjectDirectoryTemplateManagerSheet();
    }
}

async function archiveProjectDirectoryTemplate(templateId){
    const template = projectDirectoryTemplateManagerState.templates.find(item => item.id === String(templateId || ''));
    if(!template || projectDirectoryTemplateManagerState.saving) return;
    setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, saving:true, error:''});
    renderProjectDirectoryTemplateManagerSheet();
    try {
        const expectedVersion = Number(template.version);
        const payload = Number.isFinite(expectedVersion) ? {expected_version:expectedVersion} : {};
        await apiJsonResponse(assetManagerApi.archiveProjectDirectoryTemplate(template.id, payload));
        setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, selectedId:'', editor:null, archiveId:''});
        await loadProjectDirectoryTemplatesForManager();
        setStatus('目录模板已归档；历史项目不会变化');
    } catch(error) {
        setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, error:error.message || '归档目录模板失败'});
        throw error;
    } finally {
        setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, saving:false});
        renderProjectDirectoryTemplateManagerSheet();
    }
}

export { projectDirectoryTemplateSafePath, projectDirectoryTemplatePaths, normalizeProjectDirectoryTemplate, applyProjectDirectoryTemplates, projectDirectoryTemplateDraftKey, projectDirectoryTemplateDraft, projectDirectoryTemplateFallbackDraft, syncProjectDirectoryTemplateDraft, parseProjectDirectoryTemplatePaths, parseProjectDirectoryTemplateSlotMapping, projectDirectoryTemplateTreeMarkup, loadProjectDirectoryTemplatesForManager, chooseProjectDirectoryTemplate, runProjectDirectoryTemplatePendingAction, requestProjectDirectoryTemplatePendingAction, closeProjectDirectoryTemplateManagerSheet, renderProjectDirectoryTemplateEditor, renderProjectDirectoryTemplateManagerSheet, openProjectDirectoryTemplateManagerSheet, saveProjectDirectoryTemplate, setProjectDirectoryTemplateDefault, archiveProjectDirectoryTemplate };
