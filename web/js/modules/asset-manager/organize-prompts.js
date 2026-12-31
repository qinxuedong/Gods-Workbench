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

import { organizeState } from './organize-state.js';
import { activePromptCategories, activePromptCategory, activePromptLibrary, activePromptLibraryId, apiJsonResponse, escapeAttr, escapeHtml, findPromptItem, isSystemPromptLibrary, pendingBatchDelete, pendingDeletePromptId, pendingTreeDelete, promptCategoriesFor, promptCategoryVersion, promptCreateMode, promptEditMode, promptLibraries, promptLibrary, promptManageMode, promptQuery, promptTreeEdit, promptTreeFocus, render, renderAssetTreePanel, requireExpectedVersion, root, selectedPromptId, selectedPromptIds, setActivePromptCategory, setActivePromptLibraryId, setPendingBatchDelete, setPendingDeletePromptId, setPendingTreeDelete, setPromptCreateMode, setPromptEditMode, setPromptLibrary, setPromptTreeEdit, setSelectedPromptId, setSelectedPromptIds, setStatus } from '../asset-manager.js';
import assetManagerApi from './api.js';

async function currentPromptItemSnapshot(){
    organizeState.promptItemSnapshot = await apiJsonResponse(assetManagerApi.getPromptLibraryItems());
    return organizeState.promptItemSnapshot;
}

async function currentPromptItemsRevision(){
    const snapshot = await currentPromptItemSnapshot();
    return requireExpectedVersion(snapshot.revision, '提示词条目集合');
}

async function promptItemVersion(itemId){
    const snapshot = await currentPromptItemSnapshot();
    const item = (snapshot.items || []).find(value => String(value.item_id || value.id || '') === String(itemId || ''));
    if(!item) throw new Error('提示词条目已变化，请刷新');
    return requireExpectedVersion(item.version, '提示词条目');
}

function promptCategoryLabel(category='custom'){
    const found = activePromptCategories().find(cat => cat.id === category);
    if(found?.name) return found.name;
    const map = {view:'视角', storyboard:'分镜', character:'角色', product:'产品', lighting:'光影', mine:'我的', custom:'我的'};
    return map[category] || category || '自定义';
}

function promptCountForCategory(category, lib=activePromptLibrary()){
    const items = lib?.items || [];
    if(category === 'all') return items.length;
    return items.filter(item => (item.category || 'custom') === category).length;
}

function currentPromptItems(){
    const lib = activePromptLibrary();
    const query = promptQuery.trim().toLowerCase();
    return (lib?.items || []).filter(item => {
        if(activePromptCategory !== 'all' && (item.category || 'custom') !== activePromptCategory) return false;
        if(!query) return true;
        return [item.name, item.scene, item.positive, item.negative, item.category].join(' ').toLowerCase().includes(query);
    });
}

function selectedPrompt(){
    const items = currentPromptItems();
    return items.find(item => item.id === selectedPromptId) || items[0] || null;
}

function normalizePromptState(){
    const libs = promptLibraries();
    if(!activePromptLibraryId || !libs.some(lib => lib.id === activePromptLibraryId)) setActivePromptLibraryId(promptLibrary.active_library_id || libs[0]?.id || '');
    const cats = activePromptCategories();
    if(activePromptCategory !== 'all' && !cats.some(cat => cat.id === activePromptCategory)) setActivePromptCategory('all');
    const items = currentPromptItems();
    if(selectedPromptId && !items.some(item => item.id === selectedPromptId)) setSelectedPromptId('');
    if(!selectedPromptId && items.length) setSelectedPromptId(items[0].id);
    setSelectedPromptIds(new Set([...selectedPromptIds].filter(id => findPromptItem(id))));
}

function renderPromptManager(){
    normalizePromptState();
    const libs = promptLibraries();
    const lib = activePromptLibrary();
    const readonly = Boolean(lib?.readonly);
    const cats = activePromptCategories();
    const items = currentPromptItems();
    const detail = promptCreateMode ? null : selectedPrompt();
    const promptEmptyText = (lib?.items || []).length
        ? '当前条件下没有提示词。可以切换分类或清空搜索条件。'
        : `${lib?.name || '当前提示词库'} 暂无提示词${readonly ? '。' : '，点击「新增」添加。'}`;
    root.innerHTML = `
        ${renderAssetTreePanel()}}
        <section class="asset-panel asset-content ${promptManageMode ? 'manage-on' : ''}">
            <div class="content-toolbar">
                <div class="content-heading">
                    <strong>${escapeHtml(lib?.name || '提示词库')}</strong>
                    <span>共 ${items.length} 条提示词</span>
                </div>
                <div class="asset-tools">
                    <label class="asset-search-wrap"><i data-lucide="search"></i><input id="promptSearch" class="asset-search" type="search" value="${escapeAttr(promptQuery)}" placeholder="搜索名称、说明或正文"></label>
                    <button class="hw-btn hw-btn-gold" type="button" data-prompt-new ${readonly ? 'disabled' : ''}><i data-lucide="file-plus-2"></i><span>新增</span></button>
                    <button class="${promptManageMode ? 'hw-btn hw-btn-gold' : 'hw-btn'}" type="button" data-prompt-manage><i data-lucide="list-checks"></i><span>${promptManageMode ? '完成管理' : '批量管理'}</span></button>
                </div>
            </div>
            <div class="manage-tools">
                <span>已选择 ${selectedPromptIds.size} 条提示词，支持拖拽框选或逐个勾选。</span>
                <div class="asset-tools">
                    <button class="hw-btn" type="button" data-prompt-select-all ${items.length && !readonly ? '' : 'disabled'}><i data-lucide="check-square"></i><span>全选</span></button>
                    <button class="hw-btn" type="button" data-prompt-clear-selection ${selectedPromptIds.size ? '' : 'disabled'}><i data-lucide="square"></i><span>清空</span></button>
                    <button class="hw-btn hw-btn-danger ${pendingBatchDelete === 'prompt' ? 'detail-confirm' : ''}" type="button" data-prompt-delete-selected ${readonly || !selectedPromptIds.size ? 'disabled' : ''}><i data-lucide="trash-2"></i><span>${pendingBatchDelete === 'prompt' ? '确认删除' : '删除所选'}</span></button>
                </div>
            </div>
            <div class="content-scroll">
                ${items.length ? `<div class="prompt-card-grid">${items.map(item => renderPromptRow(item, readonly)).join('')}</div>` : `<div class="empty-state">${escapeHtml(promptEmptyText)}</div>`}
            </div>
        </section>
        <aside class="asset-panel asset-detail">
            ${renderPromptDetail(detail, readonly)}
        </aside>
    `;
}

function renderPromptTreeBranch(lib){
    const isActiveLib = lib.id === activePromptLibraryId;
    // 每个库渲染自己的分类，不再回退到激活库/系统库的分类（修复新库错显系统分类）。
    const cats = promptCategoriesFor(lib);
    const libId = escapeAttr(lib.id);
    const readonly = Boolean(lib.readonly);
    const showLibActions = isActiveLib && promptTreeFocus === 'library';
    return `<div class="tree-branch ${isActiveLib ? 'expanded' : ''}">
        <button class="tree-row tree-parent ${isActiveLib ? 'contains-active' : ''} ${showLibActions ? 'active' : ''}" type="button" data-prompt-lib="${libId}">
            <span class="tree-row-icon"><i data-lucide="${lib.id === 'system' ? 'sparkles' : 'book-open'}"></i></span>
            <span class="tree-row-name">${escapeHtml(lib.name || '提示词库')}</span>
            <span class="tree-row-count">${(lib.items || []).length}</span>
        </button>
        ${showLibActions ? renderPromptTreeActionBar('library') : ''}
        <div class="tree-children">
            <button class="tree-row tree-child ${isActiveLib && activePromptCategory === 'all' && promptTreeFocus === 'category' ? 'active' : ''}" type="button" data-prompt-cat="all" data-prompt-cat-lib="${libId}">
                <span class="tree-elbow"></span>
                <span class="tree-row-icon"><i data-lucide="layout-list"></i></span>
                <span class="tree-row-name">全部提示词</span>
                <span class="tree-row-count">${promptCountForCategory('all', lib)}</span>
            </button>
            ${cats.map(cat => {
                const active = isActiveLib && cat.id === activePromptCategory && promptTreeFocus === 'category';
                return `<button class="tree-row tree-child ${active ? 'active' : ''}" type="button" data-prompt-cat="${escapeAttr(cat.id)}" data-prompt-cat-lib="${libId}">
                <span class="tree-elbow"></span>
                <span class="tree-row-icon"><i data-lucide="tag"></i></span>
                <span class="tree-row-name">${escapeHtml(cat.name || promptCategoryLabel(cat.id))}</span>
                <span class="tree-row-count">${promptCountForCategory(cat.id, lib)}</span>
            </button>${active ? renderPromptTreeActionBar('category') : ''}`;
            }).join('')}
        </div>
    </div>`;
}

function renderPromptTreeActionBar(kind){
    const editHtml = renderPromptTreeInlineEdit(kind);
    if(editHtml) return editHtml;
    if(kind === 'library'){
        const lib = activePromptLibrary();
        if(lib?.readonly){
            return '<div class="tree-action-bar child-actions muted-actions"><span><i data-lucide="lock"></i>只读提示词库</span></div>';
        }
        const isSystem = isSystemPromptLibrary(lib);
        const deleteKey = `prompt-lib:${lib?.id || ''}`;
        return `<div class="tree-action-bar library-actions">
            <button type="button" data-prompt-cat-new><i data-lucide="folder-plus"></i><span>新分组</span></button>
            <button type="button" data-prompt-lib-rename><i data-lucide="pencil"></i><span>重命名</span></button>
            ${isSystem ? '' : `<button type="button" class="danger ${pendingTreeDelete === deleteKey ? 'detail-confirm' : ''}" data-prompt-lib-delete><i data-lucide="trash-2"></i><span>${pendingTreeDelete === deleteKey ? '确认删除' : '删除库'}</span></button>`}
        </div>`;
    }
    if(activePromptCategory === 'all'){
        return `<div class="tree-action-bar child-actions muted-actions"><span><i data-lucide="lock"></i>请选择具体分组后编辑</span></div>`;
    }
    if(activePromptLibrary()?.readonly){
        return '<div class="tree-action-bar child-actions muted-actions"><span><i data-lucide="lock"></i>只读分组</span></div>';
    }
    const deleteKey = `prompt-cat:${activePromptCategory}`;
    return `<div class="tree-action-bar child-actions">
        <button type="button" data-prompt-cat-rename><i data-lucide="pencil"></i><span>重命名</span></button>
        <button type="button" class="danger ${pendingTreeDelete === deleteKey ? 'detail-confirm' : ''}" data-prompt-cat-delete><i data-lucide="trash-2"></i><span>${pendingTreeDelete === deleteKey ? '确认删除' : '删除'}</span></button>
    </div>`;
}

function renderPromptTreeInlineEdit(kind){
    if(!promptTreeEdit) return '';
    if(promptTreeEdit.placement === 'head') return '';
    const expectedKinds = kind === 'library' ? ['library-new', 'library-rename', 'category-new'] : ['category-new', 'category-rename'];
    if(!expectedKinds.includes(promptTreeEdit.kind)) return '';
    const label = promptTreeEdit.label || '名称';
    return `<div class="tree-inline-edit ${kind === 'category' ? 'child-actions' : 'library-actions'}">
        <input id="promptTreeEditInput" type="text" value="${escapeAttr(promptTreeEdit.value || '')}" placeholder="${escapeAttr(label)}">
        <button type="button" class="primary" data-prompt-tree-edit-save><i data-lucide="check"></i><span>保存</span></button>
        <button type="button" data-prompt-tree-edit-cancel><i data-lucide="x"></i><span>取消</span></button>
    </div>`;
}

function renderPromptRow(item, readonly){
    const metadata = item.metadata && typeof item.metadata === 'object' ? item.metadata : {};
    const cover = String(metadata.cover_url || metadata.reference_image_urls?.[0] || '').trim();
    return `<article class="prompt-card ${item.id === selectedPromptId ? 'active' : ''}" data-prompt-row="${escapeAttr(item.id)}" tabindex="0" role="button" aria-label="查看 ${escapeAttr(item.name || '提示词')} 详情">
        <div class="prompt-card-media">
            ${cover ? `<img src="${escapeAttr(cover)}" alt="" loading="lazy" data-preview-fallback="提示词封面">` : '<div class="prompt-card-placeholder"><i data-lucide="text-cursor-input"></i><span>提示词</span></div>'}
            <input class="prompt-card-check" type="checkbox" data-prompt-check="${escapeAttr(item.id)}" aria-label="选择 ${escapeAttr(item.name || '提示词')}" ${selectedPromptIds.has(item.id) ? 'checked' : ''} ${readonly ? 'disabled' : ''}>
        </div>
        <div class="prompt-card-body">
            <div class="prompt-card-title"><strong>${escapeHtml(item.name || '提示词')}</strong><span class="prompt-tag">${escapeHtml(promptCategoryLabel(item.category || 'custom'))}</span></div>
            <div class="prompt-card-scene">${escapeHtml(item.scene || '未填写用途说明')}</div>
            <div class="prompt-card-text">${escapeHtml(item.positive || '')}</div>
        </div>
    </article>`;
}

function renderPromptDetail(item, readonly){
    if(promptCreateMode && !readonly){
        return `
            <div class="panel-head">
                <div class="panel-title"><strong>新增提示词</strong><span>保存到当前提示词库</span></div>
                <div class="panel-actions">
                    <button class="hw-btn hw-btn-gold" type="button" data-prompt-create-save><i data-lucide="check"></i><span>保存</span></button>
                    <button class="hw-btn hw-btn-icon" type="button" data-prompt-edit-cancel title="取消"><i data-lucide="x"></i></button>
                </div>
            </div>
            <div class="detail-scroll">
                <div class="inline-edit-form">
                    <label class="inline-edit-field"><span>名称</span><input id="promptEditName" type="text" value="" placeholder="提示词名称"></label>
                    <label class="inline-edit-field"><span>用途说明</span><textarea id="promptEditScene" placeholder="用途说明"></textarea></label>
                    <label class="inline-edit-field"><span>正向提示词</span><textarea id="promptEditPositive" placeholder="正向提示词"></textarea></label>
                    <label class="inline-edit-field"><span>负向提示词</span><textarea id="promptEditNegative" placeholder="负向提示词"></textarea></label>
                </div>
            </div>
        `;
    }
    if(!item) return `<div class="panel-head"><div class="panel-title"><strong>提示词预览</strong><span>选择一条提示词查看全文</span></div></div><div class="detail-scroll"><div class="detail-empty"><i data-lucide="text-cursor-input"></i><span>暂无可预览提示词</span></div></div>`;
    if(promptEditMode && item.id === selectedPromptId && !readonly){
        return `
            <div class="panel-head">
                <div class="panel-title"><strong>编辑提示词</strong><span>在当前库内保存</span></div>
                <div class="panel-actions">
                    <button class="hw-btn hw-btn-gold" type="button" data-prompt-edit-save="${escapeAttr(item.id)}"><i data-lucide="check"></i><span>保存</span></button>
                    <button class="hw-btn hw-btn-icon" type="button" data-prompt-edit-cancel title="取消"><i data-lucide="x"></i></button>
                </div>
            </div>
            <div class="detail-scroll">
                <div class="inline-edit-form">
                    <label class="inline-edit-field"><span>名称</span><input id="promptEditName" type="text" value="${escapeAttr(item.name || '')}" placeholder="提示词名称"></label>
                    <label class="inline-edit-field"><span>用途说明</span><textarea id="promptEditScene" placeholder="用途说明">${escapeHtml(item.scene || '')}</textarea></label>
                    <label class="inline-edit-field"><span>正向提示词</span><textarea id="promptEditPositive" placeholder="正向提示词">${escapeHtml(item.positive || '')}</textarea></label>
                    <label class="inline-edit-field"><span>负向提示词</span><textarea id="promptEditNegative" placeholder="负向提示词">${escapeHtml(item.negative || '')}</textarea></label>
                </div>
            </div>
        `;
    }
    const params = item.params && typeof item.params === 'object' ? Object.entries(item.params) : [];
    return `
        <div class="panel-head">
            <div class="panel-title"><strong>提示词预览</strong><span>${escapeHtml(promptCategoryLabel(item.category || 'custom'))}</span></div>
            <div class="panel-actions">
                <button class="hw-btn hw-btn-icon" type="button" data-prompt-edit-start="${escapeAttr(item.id)}" ${readonly ? 'disabled' : ''} title="编辑"><i data-lucide="pencil"></i></button>
                <button class="hw-btn hw-btn-icon hw-btn-danger ${pendingDeletePromptId === item.id ? 'detail-confirm' : ''}" type="button" data-prompt-delete="${escapeAttr(item.id)}" ${readonly ? 'disabled' : ''} title="${pendingDeletePromptId === item.id ? '再次点击确认删除' : '删除'}"><i data-lucide="trash-2"></i></button>
            </div>
        </div>
        <div class="detail-scroll">
            <div class="prompt-detail-head">
                <div class="prompt-detail-title">${escapeHtml(item.name || '提示词')}</div>
                <div class="prompt-detail-scene">${escapeHtml(item.scene || '未填写用途说明')}</div>
            </div>
            <section class="prompt-block">
                <div class="prompt-block-head"><span>正向提示词</span><span>${String(item.positive || '').length} 字符</span></div>
                <textarea class="prompt-block-body" readonly spellcheck="false">${escapeHtml(item.positive || '未填写')}</textarea>
            </section>
            <section class="prompt-block">
                <div class="prompt-block-head"><span>负向提示词</span><span>${String(item.negative || '').length} 字符</span></div>
                <textarea class="prompt-block-body negative" readonly spellcheck="false">${escapeHtml(item.negative || '未填写')}</textarea>
            </section>
            ${params.length ? `<div class="params-list">${params.map(([key, value]) => `<div class="param-row"><strong>${escapeHtml(key)}</strong><span>${escapeHtml(value)}</span></div>`).join('')}</div>` : ''}
        </div>
    `;
}

function detailViewerPromptText(item={}){
    return [
        item.scene ? `用途说明\n${item.scene}` : '',
        item.positive ? `正向提示词\n${item.positive}` : '',
        item.negative ? `负向提示词\n${item.negative}` : '',
    ].filter(Boolean).join('\n\n');
}

async function createPromptLibrary(){
    const name = window.prompt('提示词库名称', '新提示词库');
    if(!String(name || '').trim()) return;
    const data = await apiJsonResponse(assetManagerApi.createPromptLibrary({name, expected_version:requireExpectedVersion(promptLibrary.version, '提示词库目录')}));
    setPromptLibrary(data.library || promptLibrary);
    setActivePromptLibraryId(data.prompt_library?.id || activePromptLibraryId);
    setActivePromptCategory('all');
    setSelectedPromptId('');
    render();
}

async function deletePromptCategory(){
    if(activePromptCategory === 'all'){
        setStatus('请选择具体分组后删除');
        return;
    }
    const key = `prompt-cat:${activePromptCategory}`;
    if(pendingTreeDelete !== key){
        setPendingTreeDelete(key);
        setPromptTreeEdit(null);
        render();
        setStatus('再次点击确认删除分组');
        return;
    }
    const data = await apiJsonResponse(assetManagerApi.deletePromptLibraryCategory(activePromptCategory, promptCategoryVersion(activePromptCategory)));
    setPromptLibrary(data.library || promptLibrary);
    setActivePromptCategory('all');
    setPendingTreeDelete('');
    render();
    setStatus('分组已删除');
}

async function renamePromptLibrary(){
    const lib = activePromptLibrary();
    const name = window.prompt('提示词库名称', lib?.name || '');
    if(!lib || !String(name || '').trim()) return;
    const data = await apiJsonResponse(assetManagerApi.renamePromptLibrary(lib.id, {name, expected_version:requireExpectedVersion(lib.version, '提示词库')}));
    setPromptLibrary(data.library || promptLibrary);
    render();
}

async function deletePromptLibrary(){
    const lib = activePromptLibrary();
    if(!lib) return;
    if(isSystemPromptLibrary(lib)){ setStatus('系统提示词库不能删除'); return; }
    const key = `prompt-lib:${lib.id}`;
    if(pendingTreeDelete !== key){
        setPendingTreeDelete(key);
        setPromptTreeEdit(null);
        render();
        setStatus('再次点击确认删除提示词库');
        return;
    }
    const data = await apiJsonResponse(assetManagerApi.deletePromptLibrary(lib.id, requireExpectedVersion(lib.version, '提示词库')));
    setPromptLibrary(data.library || promptLibrary);
    setActivePromptLibraryId(promptLibrary.active_library_id || promptLibraries()[0]?.id || 'system');
    setActivePromptCategory('all');
    setSelectedPromptId('');
    selectedPromptIds.clear();
    setPendingTreeDelete('');
    render();
    setStatus('提示词库已删除');
}

async function createPromptItem(){
    const lib = activePromptLibrary();
    if(!lib) return;
    const name = window.prompt('提示词名称', '新提示词');
    if(!String(name || '').trim()) return;
    const scene = window.prompt('用途说明', '') || '';
    const positive = window.prompt('正向提示词内容', '');
    if(!String(positive || '').trim()) return;
    const negative = window.prompt('负向提示词内容', '') || '';
    const category = activePromptCategory === 'all' ? 'custom' : activePromptCategory;
    const data = await apiJsonResponse(assetManagerApi.createPromptLibraryItem({library_id:lib.id, name, positive, negative, category, scene, expected_version:await currentPromptItemsRevision()}));
    setPromptLibrary(data.library || promptLibrary);
    setSelectedPromptId(data.item?.id || selectedPromptId);
    render();
}

async function savePromptCreate(){
    const lib = activePromptLibrary();
    const name = document.getElementById('promptEditName')?.value || '';
    const scene = document.getElementById('promptEditScene')?.value || '';
    const positive = document.getElementById('promptEditPositive')?.value || '';
    const negative = document.getElementById('promptEditNegative')?.value || '';
    if(!lib) return;
    if(!String(name || '').trim() || !String(positive || '').trim()){
        setStatus('名称和正向提示词不能为空');
        return;
    }
    const category = activePromptCategory === 'all' ? 'custom' : activePromptCategory;
    const data = await apiJsonResponse(assetManagerApi.createPromptLibraryItem({library_id:lib.id, name, positive, negative, category, scene, expected_version:await currentPromptItemsRevision()}));
    setPromptLibrary(data.library || promptLibrary);
    setSelectedPromptId(data.item?.id || selectedPromptId);
    setPromptCreateMode(false);
    render();
    setStatus('提示词已新增');
}

async function editPromptItem(id){
    const item = findPromptItem(id);
    const lib = activePromptLibrary();
    if(!item || !lib) return;
    const name = window.prompt('提示词名称', item.name || '');
    if(!String(name || '').trim()) return;
    const scene = window.prompt('用途说明', item.scene || '') || '';
    const positive = window.prompt('正向提示词内容', item.positive || '');
    if(!String(positive || '').trim()) return;
    const negative = window.prompt('负向提示词内容', item.negative || '') || '';
    const data = await apiJsonResponse(assetManagerApi.updatePromptLibraryItem(id, {library_id:lib.id, name, positive, negative, category:item.category || 'custom', scene, expected_version:await promptItemVersion(id)}));
    setPromptLibrary(data.library || promptLibrary);
    setSelectedPromptId(id);
    render();
}

async function savePromptEdit(id){
    const item = findPromptItem(id);
    const lib = activePromptLibrary();
    const name = document.getElementById('promptEditName')?.value || '';
    const scene = document.getElementById('promptEditScene')?.value || '';
    const positive = document.getElementById('promptEditPositive')?.value || '';
    const negative = document.getElementById('promptEditNegative')?.value || '';
    if(!item || !lib) return;
    if(!String(name || '').trim() || !String(positive || '').trim()){
        setStatus('名称和正向提示词不能为空');
        return;
    }
    const data = await apiJsonResponse(assetManagerApi.updatePromptLibraryItem(id, {library_id:lib.id, name, positive, negative, category:item.category || 'custom', scene, expected_version:await promptItemVersion(id)}));
    setPromptLibrary(data.library || promptLibrary);
    setSelectedPromptId(id);
    setPromptEditMode(false);
    render();
    setStatus('提示词已保存');
}

async function deletePromptItem(id){
    const item = findPromptItem(id);
    if(!item) return;
    const data = await apiJsonResponse(assetManagerApi.deletePromptLibraryItem(id, await currentPromptItemsRevision()));
    setPromptLibrary(data.library || promptLibrary);
    selectedPromptIds.delete(id);
    if(selectedPromptId === id) setSelectedPromptId('');
    setPendingDeletePromptId('');
    render();
    setStatus('提示词已删除');
}

async function deleteSelectedPrompts(){
    if(!selectedPromptIds.size) return;
    if(pendingBatchDelete !== 'prompt'){
        setPendingBatchDelete('prompt');
        render();
        setStatus('再次点击确认删除所选提示词');
        return;
    }
    const ids = [...selectedPromptIds];
    const data = await apiJsonResponse(assetManagerApi.deletePromptLibraryItems({ids, expected_version:await currentPromptItemsRevision()}));
    setPromptLibrary(data.library || promptLibrary);
    if(ids.includes(selectedPromptId)) setSelectedPromptId('');
    selectedPromptIds.clear();
    setPendingBatchDelete('');
    render();
}

export { currentPromptItemSnapshot, currentPromptItemsRevision, promptItemVersion, promptCategoryLabel, promptCountForCategory, currentPromptItems, selectedPrompt, normalizePromptState, renderPromptManager, renderPromptTreeBranch, renderPromptTreeActionBar, renderPromptTreeInlineEdit, renderPromptRow, renderPromptDetail, detailViewerPromptText, createPromptLibrary, deletePromptCategory, renamePromptLibrary, deletePromptLibrary, createPromptItem, savePromptCreate, editPromptItem, savePromptEdit, deletePromptItem, deleteSelectedPrompts };
