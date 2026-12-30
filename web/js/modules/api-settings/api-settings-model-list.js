// API 设置域：模型行管理、协议下拉与增删改交互
const FIXED_PROTOCOL_PROVIDER_IDS = new Set(['modelscope', 'volcengine']);
function providerSupportsModelProtocol(item){
    return Boolean(item) && !FIXED_PROTOCOL_PROVIDER_IDS.has(item.id) && !CLI_PROTOCOLS.has(String(item.protocol || '').toLowerCase());
}
function modelProtocolSelectHtml(kind, index, model, item){
    if(!providerSupportsModelProtocol(item)) return '';
    if(kind === 'video' || kind === 'audio') return '';
    const map = (item.model_protocols && typeof item.model_protocols === 'object') ? item.model_protocols : {};
    let current = String(map[String(model || '').trim()] || '').toLowerCase();
    const opt = (val, label) => `<option value="${val}" ${current === val ? 'selected' : ''}>${label}</option>`;
    return `<select class="model-protocol-select" aria-label="${escapeAttr(model || '新模型')} 使用协议" title="该模型使用的协议，默认跟随平台全局协议" onchange="updateModelProtocol('${kind}', ${index}, this.value)">
        <option value="" ${current === '' ? 'selected' : ''}>跟随平台</option>
        ${opt('openai', 'OpenAI')}
        ${opt('gemini', 'Gemini')}
    </select>`;
}
function modelListContainer(kind){
    if(kind === 'image') return imageModelList;
    if(kind === 'video') return videoModelList;
    if(kind === 'audio') return audioModelList;
    return chatModelList;
}
function visibleModelEntries(kind, item){
    const key = modelListKey(kind);
    const models = Array.isArray(item?.[key]) ? item[key] : [];
    const query = String(modelSearchByKind[kind] || '').trim().toLowerCase();
    return models.map((model, index) => ({ model, index })).filter(({ model }) => {
        if(!query) return true;
        const raw = String(model || '').toLowerCase();
        const label = String(modelDisplayName(model, item, kind) || '').toLowerCase();
        return raw.includes(query) || label.includes(query);
    });
}
function syncModelManageBar(kind, item, entries){
    const bar = document.querySelector(`[data-model-manage-bar="${kind}"]`);
    if(!bar) return;
    const key = modelListKey(kind);
    const total = Array.isArray(item?.[key]) ? item[key].length : 0;
    bar.hidden = total === 0;
    const selected = modelSelectedIndices[kind];
    // 清理越界索引
    for(const idx of Array.from(selected)){
        if(idx < 0 || idx >= total) selected.delete(idx);
    }
    const visibleIndices = entries.map(e => e.index);
    const allVisibleSelected = visibleIndices.length > 0 && visibleIndices.every(i => selected.has(i));
    const selectAllBtn = bar.querySelector(`[data-model-select-all="${kind}"]`);
    if(selectAllBtn){
        selectAllBtn.setAttribute('aria-pressed', String(allVisibleSelected));
        selectAllBtn.disabled = visibleIndices.length === 0;
    }
    const batchDelBtn = bar.querySelector(`[data-model-batch-delete="${kind}"]`);
    if(batchDelBtn){
        const count = selected.size;
        batchDelBtn.disabled = count === 0;
        const label = tr('api.modelBatchDelete');
        batchDelBtn.textContent = count > 0 ? `${label} (${count})` : label;
    }
}
function setModelSearch(kind, value){
    modelSearchByKind[kind] = String(value || '');
    renderModels(kind);
}
function toggleModelRowSelect(kind, index){
    const selected = modelSelectedIndices[kind];
    if(selected.has(index)) selected.delete(index);
    else selected.add(index);
    renderModels(kind);
}
function toggleSelectAllModels(kind){
    const item = provider();
    if(!item) return;
    const entries = visibleModelEntries(kind, item);
    const selected = modelSelectedIndices[kind];
    const allSelected = entries.length > 0 && entries.every(e => selected.has(e.index));
    if(allSelected) entries.forEach(e => selected.delete(e.index));
    else entries.forEach(e => selected.add(e.index));
    renderModels(kind);
}
function removeSelectedModels(kind){
    const item = provider();
    if(!item) return;
    const key = modelListKey(kind);
    if(!Array.isArray(item[key])) return;
    const indices = Array.from(modelSelectedIndices[kind]).filter(i => i >= 0 && i < item[key].length).sort((a, b) => b - a);
    if(!indices.length) return;
    const removedNames = [];
    indices.forEach(idx => {
        const removed = String(item[key][idx] || '').trim();
        item[key].splice(idx, 1);
        if(removed) removedNames.push(removed);
    });
    removedNames.forEach(removed => {
        if(item.model_protocols && typeof item.model_protocols === 'object' && !modelProtocolStillUsed(item, removed)){
            delete item.model_protocols[removed];
        }
        if(item.model_names && typeof item.model_names === 'object' && !modelProtocolStillUsed(item, removed)){
            delete item.model_names[removed];
        }
    });
    modelSelectedIndices[kind].clear();
    pruneModelRowError(item, key);
    renderModels(kind);
    if(kind === 'image') renderMsLoras();
    updateDirtyState();
    setStatus(trf('api.modelBatchDeleted', { count: indices.length, kind: modelKindLabel(kind) }), 'success');
}
function clearAllModels(kind){
    const item = provider();
    if(!item) return;
    const key = modelListKey(kind);
    const models = Array.isArray(item[key]) ? item[key] : [];
    if(!models.length) return;
    if(!window.confirm(trf('api.modelClearConfirm', { kind: modelKindLabel(kind), count: models.length }))) return;
    const removedNames = models.map(m => String(m || '').trim()).filter(Boolean);
    item[key] = [];
    removedNames.forEach(removed => {
        if(item.model_protocols && typeof item.model_protocols === 'object' && !modelProtocolStillUsed(item, removed)){
            delete item.model_protocols[removed];
        }
        if(item.model_names && typeof item.model_names === 'object' && !modelProtocolStillUsed(item, removed)){
            delete item.model_names[removed];
        }
    });
    modelSelectedIndices[kind].clear();
    modelSearchByKind[kind] = '';
    const searchInput = document.querySelector(`[data-model-search="${kind}"]`);
    if(searchInput) searchInput.value = '';
    pruneModelRowError(item, key);
    renderModels(kind);
    if(kind === 'image') renderMsLoras();
    updateDirtyState();
    setStatus(trf('api.modelBatchDeleted', { count: removedNames.length || models.length, kind: modelKindLabel(kind) }), 'success');
}
function setDefaultModel(kind, index){
    const item = provider();
    if(!item) return;
    const key = modelListKey(kind);
    if(!Array.isArray(item[key]) || index <= 0 || index >= item[key].length) return;
    const [chosen] = item[key].splice(index, 1);
    item[key].unshift(chosen);
    modelSelectedIndices[kind].clear();
    renderModels(kind);
    if(kind === 'image') renderMsLoras();
    updateDirtyState();
    setStatus(trf('api.modelSetDefaultDone', { model: String(chosen || '').trim(), kind: modelKindLabel(kind) }), 'success');
}
function renderModels(kind){
    const item = provider();
    const key = modelListKey(kind);
    const list = modelListContainer(kind);
    const models = item?.[key] || [];
    updateModelTabCounts(item);
    const entries = visibleModelEntries(kind, item);
    syncModelManageBar(kind, item, entries);
    if(!list) return;
    if(!models.length){
        list.innerHTML = `<div class="empty">${escapeHtml(tr('api.noModels'))}</div>`;
        return;
    }
    if(!entries.length){
        list.innerHTML = `<div class="empty">${escapeHtml(tr('api.modelSearchEmpty'))}</div>`;
        return;
    }
    const showProtocol = kind !== 'video' && kind !== 'audio' && providerSupportsModelProtocol(item);
    const kindLabel = modelKindLabel(kind);
    const requiredLabel = tr('api.modelIdRequired');
    const defaultBadgeLabel = tr('api.modelDefaultBadge');
    const setDefaultLabel = tr('api.modelSetDefault');
    const selected = modelSelectedIndices[kind];
    list.innerHTML = entries.map(({ model, index }) => {
        const label = modelDisplayName(model, item, kind);
        const trimmed = String(model || '').trim();
        const invalid = !trimmed && hasModelRowError(item, key);
        const checked = selected.has(index);
        const defaultControl = trimmed
            ? (index === 0
                ? `<span class="model-default-badge" data-model-default="true">${escapeHtml(defaultBadgeLabel)}</span>`
                : `<span class="hw-btn hw-btn-sm model-set-default-btn" role="button" tabindex="0" onclick="setDefaultModel('${kind}', ${index})" onkeydown="handleAccessibleActionKey(event, () => setDefaultModel('${kind}', ${index}))" title="${escapeAttr(setDefaultLabel)}">${escapeHtml(setDefaultLabel)}</span>`)
            : '';
        return `
            <div class="model-row${showProtocol ? ' has-protocol' : ''}${invalid ? ' is-invalid' : ''}" data-model-index="${index}">
                <span class="model-row-check-btn" role="checkbox" tabindex="0" aria-checked="${checked}" aria-label="${escapeAttr('选择模型 ' + (trimmed || String(index + 1)))}" onclick="toggleModelRowSelect('${kind}', ${index})" onkeydown="handleAccessibleActionKey(event, () => toggleModelRowSelect('${kind}', ${index}))"><i data-lucide="check"></i></span>
                <div class="model-id-field">
                    ${label && label !== model ? `<div class="model-display-name">${escapeHtml(label)}</div>` : ''}
                    <input aria-label="${escapeAttr(kindLabel)}模型 ID ${index + 1}" spellcheck="false" autocomplete="off" value="${escapeAttr(model)}" oninput="updateModel('${kind}', ${index}, this.value, this)"${invalid ? ' aria-invalid="true"' : ''}>
                    ${invalid ? `<div class="model-row-error" role="alert">${escapeHtml(requiredLabel)}</div>` : ''}
                </div>
                ${defaultControl}
                ${modelProtocolSelectHtml(kind, index, model, item)}
                <button class="hw-btn hw-btn-danger hw-btn-icon btn-size-sm" type="button" onclick="removeModel('${kind}', ${index})" aria-label="${escapeAttr('删除模型 ' + (model || String(index + 1)))}" title="删除"><i data-lucide="trash-2" class="w-4 h-4"></i></button>
            </div>
        `;
    }).join('');
    refreshIcons();
}

function addModel(kind){
    const item = provider();
    if(!item) return;
    const key = modelListKey(kind);
    item[key] = [...(item[key] || []), ''];
    // 再次新增行清除该列表的错误标记，新空行等下次保存校验再标红。
    clearModelRowError(item, key);
    renderModels(kind);
    if(kind === 'image') renderMsLoras();
    const input = modelListContainer(kind)?.querySelector(`[data-model-index="${item[key].length - 1}"] input`);
    if(input){
        input.scrollIntoView({block:'nearest'});
        input.focus();
    }
    setStatus(tr('api.modelRowAddedStatus'));
}
function modelProtocolStillUsed(item, name){
    if(!item || !name) return false;
    const lists = ['image_models', 'chat_models', 'video_models'];
    return lists.some(k => Array.isArray(item[k]) && item[k].includes(name));
}
function sanitizeModelProtocols(item){
    const source = (item?.model_protocols && typeof item.model_protocols === 'object') ? item.model_protocols : {};
    const imageChatModels = new Set([...(item?.image_models || []), ...(item?.chat_models || [])].map(model => String(model || '').trim()).filter(Boolean));
    const out = {};
    Object.entries(source).forEach(([rawName, rawProto]) => {
        const name = String(rawName || '').trim();
        const proto = String(rawProto || '').trim().toLowerCase();
        if(!name) return;
        if(imageChatModels.has(name) && (proto === 'openai' || proto === 'gemini')){
            out[name] = proto;
        }
    });
    return out;
}
function applyAutoModelProtocols(item){
    if(!providerSupportsModelProtocol(item)) return;
    if(!item.model_protocols || typeof item.model_protocols !== 'object') item.model_protocols = {};
    [...(item.image_models || []), ...(item.chat_models || [])].forEach(model => {
        const name = String(model || '').trim();
        if(!name) return;
        if(name.toLowerCase().includes('gemini') && !item.model_protocols[name]){
            item.model_protocols[name] = 'gemini';
        }
    });
}
function updateModel(kind, index, value, inputEl){
    const item = provider();
    if(!item) return;
    const key = modelListKey(kind);
    if(!Array.isArray(item[key])) return;
    const oldName = String(item[key][index] || '').trim();
    const newName = String(value || '').trim();
    item[key][index] = value;
    if(newName){
        if(inputEl){
            const row = inputEl.closest('.model-row');
            if(row){
                row.classList.remove('is-invalid');
                row.querySelector('.model-row-error')?.remove();
            }
            inputEl.removeAttribute('aria-invalid');
        }
        pruneModelRowError(item, key);
    }
    // 重命名时迁移该模型的协议覆盖
    if(item.model_protocols && typeof item.model_protocols === 'object' && oldName && oldName !== newName){
        if(Object.prototype.hasOwnProperty.call(item.model_protocols, oldName)){
            const proto = item.model_protocols[oldName];
            // 旧名称在其他列表里不再使用时才删除旧键
            const stillUsedElsewhere = (() => {
                const lists = ['image_models', 'chat_models', 'video_models'];
                return lists.some(k => Array.isArray(item[k]) && item[k].some((m, i) => !(k === key && i === index) && String(m || '').trim() === oldName));
            })();
            if(!stillUsedElsewhere) delete item.model_protocols[oldName];
            if(newName) item.model_protocols[newName] = proto;
        }
    }
    if(item.model_names && typeof item.model_names === 'object' && oldName && oldName !== newName){
        if(Object.prototype.hasOwnProperty.call(item.model_names, oldName)){
            const label = item.model_names[oldName];
            if(!modelProtocolStillUsed(item, oldName)) delete item.model_names[oldName];
            if(newName && label && label !== newName) item.model_names[newName] = label;
        }
    }
    if(kind === 'image') renderMsLoras();
}
function updateModelProtocol(kind, index, value){
    const item = provider();
    const key = kind === 'image' ? 'image_models' : kind === 'video' ? 'video_models' : 'chat_models';
    const name = String(item[key]?.[index] || '').trim();
    if(!name) return;
    if(!item.model_protocols || typeof item.model_protocols !== 'object') item.model_protocols = {};
    const proto = String(value || '').trim().toLowerCase();
    if(kind !== 'video' && (proto === 'openai' || proto === 'gemini')){
        item.model_protocols[name] = proto;
    } else {
        delete item.model_protocols[name];
    }
}
function removeModel(kind, index){
    const item = provider();
    if(!item) return;
    const key = modelListKey(kind);
    if(!Array.isArray(item[key])) return;
    const removed = String(item[key][index] || '').trim();
    item[key].splice(index, 1);
    if(modelSelectedIndices[kind] && modelSelectedIndices[kind].size){
        const remapped = new Set();
        modelSelectedIndices[kind].forEach(idx => {
            if(idx < index) remapped.add(idx);
            else if(idx > index) remapped.add(idx - 1);
        });
        modelSelectedIndices[kind] = remapped;
    }
    // 清理不再使用的协议覆盖
    if(removed && item.model_protocols && typeof item.model_protocols === 'object' && !modelProtocolStillUsed(item, removed)){
        delete item.model_protocols[removed];
    }
    if(removed && item.model_names && typeof item.model_names === 'object' && !modelProtocolStillUsed(item, removed)){
        delete item.model_names[removed];
    }
    pruneModelRowError(item, key);
    renderModels(kind);
    if(kind === 'image') renderMsLoras();
}
