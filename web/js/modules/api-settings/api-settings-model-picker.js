// API 设置域：官方模型列表格式化、排序与多列选择器弹窗
let lastFetchedAll = [];          // 全部模型 id 列表
let lastFetchedProviderId = '';
let lastFetchedSuggestion = null; // 后端自动分类建议
let lastFetchedModelNames = {};   // {模型 id: 官方完整展示名}
let lastFetchedModelNamesByKind = { image: {}, video: {}, audio: {}, chat: {} };
let lastFetchedModelDescriptions = {};   // {模型 id: 官方中文介绍}
let lastFetchedModelDescriptionsByKind = { image: {}, video: {}, audio: {}, chat: {} };

const PICKER_COLUMN_ORDER = Object.freeze(['image', 'video', 'audio', 'chat']);
const PICKER_COLUMN_LABELS = Object.freeze({
    image: '图像',
    video: '视频',
    audio: '音频',
    chat: 'LLM',
});

function setFetchedModelState(data){
    lastFetchedProviderId = selectedId;
    lastFetchedAll = Array.isArray(data?.all) ? data.all : [];
    lastFetchedSuggestion = {
        image: new Set(data?.image_models || []),
        video: new Set(data?.video_models || []),
        audio: new Set(data?.audio_models || []),
        chat: new Set(data?.chat_models || []),
    };
    lastFetchedModelNames = (data?.model_names && typeof data.model_names === 'object') ? {...data.model_names} : {};
    const byKind = (data?.model_names_by_kind && typeof data.model_names_by_kind === 'object') ? data.model_names_by_kind : {};
    lastFetchedModelNamesByKind = {
        image: (byKind.image && typeof byKind.image === 'object') ? {...byKind.image} : {},
        video: (byKind.video && typeof byKind.video === 'object') ? {...byKind.video} : {},
        audio: (byKind.audio && typeof byKind.audio === 'object') ? {...byKind.audio} : {},
        chat: (byKind.chat && typeof byKind.chat === 'object') ? {...byKind.chat} : {},
    };
    lastFetchedModelDescriptions = (data?.model_descriptions && typeof data.model_descriptions === 'object') ? {...data.model_descriptions} : {};
    const descByKind = (data?.model_descriptions_by_kind && typeof data.model_descriptions_by_kind === 'object') ? data.model_descriptions_by_kind : {};
    lastFetchedModelDescriptionsByKind = {
        image: (descByKind.image && typeof descByKind.image === 'object') ? {...descByKind.image} : {},
        video: (descByKind.video && typeof descByKind.video === 'object') ? {...descByKind.video} : {},
        audio: (descByKind.audio && typeof descByKind.audio === 'object') ? {...descByKind.audio} : {},
        chat: (descByKind.chat && typeof descByKind.chat === 'object') ? {...descByKind.chat} : {},
    };
}
function formatJimengOfficialName(raw, kind = ''){
    const lower = String(raw || '').trim().toLowerCase();
    if(kind === 'image'){
        const m = raw.match(/^(\d+(?:\.\d+)?)\s*(pro|fast|mini|lite|vip)?$/i);
        if(m){
            const suffix = m[2] ? (m[2].toLowerCase() === 'vip' ? 'VIP' : m[2][0].toUpperCase() + m[2].slice(1).toLowerCase()) : '';
            return suffix ? `Seedream ${m[1]} ${suffix}` : `Seedream ${m[1]}`;
        }
    }
    if(kind === 'video'){
        const sm = lower.match(/^seedance\s*(\d+(?:\.\d+)?)\s*(pro|fast|mini|lite)?(?:[_\s-]*(vip))?$/);
        if(sm){
            const parts = ['Seedance', sm[1]];
            if(sm[2]) parts.push(sm[2][0].toUpperCase() + sm[2].slice(1));
            if(sm[3]) parts.push('VIP');
            return parts.join(' ');
        }
        const lm = lower.match(/^(\d+(?:\.\d+)?)[_\s-]*(pro|fast|mini|lite)?(?:[_\s-]*(vip))?$/);
        if(lm){
            const parts = ['即梦视频', lm[1]];
            if(lm[2]) parts.push(lm[2][0].toUpperCase() + lm[2].slice(1));
            if(lm[3]) parts.push('VIP');
            return parts.join(' ');
        }
    }
    return '';
}
function modelDisplayName(model, item, kind = ''){
    const raw = String(model || '').trim();
    if(!raw) return '';
    if(kind && lastFetchedModelNamesByKind?.[kind]?.[raw]) return String(lastFetchedModelNamesByKind[kind][raw]);
    if(lastFetchedProviderId === item?.id && lastFetchedModelNames?.[raw]) return String(lastFetchedModelNames[raw]);
    if(item?.model_names && typeof item.model_names === 'object' && item.model_names[raw]) return String(item.model_names[raw]);
    if(String(item?.protocol || '').toLowerCase() === 'jimeng'){
        const official = formatJimengOfficialName(raw, kind);
        if(official) return official;
    }
    return raw;
}
function modelDescription(model, item, kind = ''){
    const raw = String(model || '').trim();
    if(!raw) return '';
    if(kind && lastFetchedModelDescriptionsByKind?.[kind]?.[raw]) return String(lastFetchedModelDescriptionsByKind[kind][raw]);
    if(lastFetchedProviderId === item?.id && lastFetchedModelDescriptions?.[raw]) return String(lastFetchedModelDescriptions[raw]);
    if(item?.model_descriptions && typeof item.model_descriptions === 'object' && item.model_descriptions[raw]) return String(item.model_descriptions[raw]);
    return '';
}
function modelNewestSortTuple(modelId, cat = ''){
    const lower = String(modelId || '').trim().toLowerCase();
    const familyBoost = (cat === 'video' && lower.includes('seedance')) ? 1 : 0;
    let dateVal = 0;
    let withoutDate = lower;
    const ymd = lower.match(/(20[2-9]\d)[-._]?([01]\d)[-._]?([0-3]\d)/);
    if(ymd){
        dateVal = Number(`${ymd[1]}${ymd[2]}${ymd[3]}`) || 0;
        withoutDate = lower.slice(0, ymd.index) + ' ' + lower.slice(ymd.index + ymd[0].length);
    } else {
        const md = lower.match(/(?<![0-9])([01]\d)-([0-3]\d)(?![0-9])/);
        if(md){
            dateVal = Number(`2025${md[1]}${md[2]}`) || 0;
            withoutDate = lower.slice(0, md.index) + ' ' + lower.slice(md.index + md[0].length);
        }
    }
    let major = 0;
    let minor = 0;
    const re = /(?<![a-z0-9.])(\d{1,2})(?:[._-](\d{1,2}))?(?![0-9])/gi;
    let match;
    while((match = re.exec(withoutDate)) !== null){
        const candMajor = Number(match[1]) || 0;
        const candMinor = match[2] !== undefined ? (Number(match[2]) || 0) : 0;
        if(candMajor > major || (candMajor === major && candMinor > minor)){
            major = candMajor;
            minor = candMinor;
        }
    }
    const isVip = /(?<![a-z])vip(?![a-z])/i.test(lower) ? 1 : 0;
    let tier = 1;
    if(/(?<![a-z])(?:ultra|opus|max)(?![a-z])/i.test(lower)) tier = 4;
    else if(/(?<![a-z])(?:pro|sonnet|hd|high|plus)(?![a-z])/i.test(lower)) tier = 3;
    else if(/(?<![a-z])(?:fast|turbo|flash)(?![a-z])/i.test(lower)) tier = 2;
    else if(/(?<![a-z])(?:mini|lite|nano|haiku)(?![a-z])/i.test(lower)) tier = 0;
    return [familyBoost, major, minor, dateVal, isVip, tier, lower];
}
function compareModelsNewestFirst(a, b, cat = ''){
    const ta = modelNewestSortTuple(a, cat);
    const tb = modelNewestSortTuple(b, cat);
    for(let i = 0; i < 6; i++){
        if(ta[i] !== tb[i]) return tb[i] - ta[i];
    }
    return ta[6].localeCompare(tb[6]);
}

async function fetchModels(){ return performModelProbe('fetch-models'); }

// —— 模型选择器浮层 ——
// 按「分类::模型ID」建键，避免跨分类同 ID（如 3.0 同时属于图像与视频）互相覆盖；勾选 = 纳入该分类
let pickerState = { entries: {}, selected: {} };
let pickerInitialStateJson = '';
let pickerVisibleKeys = [];
function pickerEntryKey(cat, id){ return `${cat}::${id}`; }
function openModelPicker(){
    const item = provider();
    if(!item || lastFetchedProviderId !== item.id || !lastFetchedAll.length){ alert('请先读取当前平台的模型目录'); return; }
    const existing = {
        image: new Set(item.image_models || []),
        video: new Set(item.video_models || []),
        audio: new Set(item.audio_models || []),
        chat: new Set(item.chat_models || []),
    };
    pickerState = { entries: {}, selected: {} };
    const seenIds = new Set();
    const addEntry = (cat, rawId) => {
        const id = String(rawId || '').trim();
        if(!id) return;
        const key = pickerEntryKey(cat, id);
        if(!pickerState.entries[key]){
            pickerState.entries[key] = { key, id, cat };
            pickerState.selected[key] = existing[cat].has(id);
        }
        seenIds.add(id);
    };
    PICKER_COLUMN_ORDER.forEach(cat => {
        (lastFetchedSuggestion?.[cat] || []).forEach(id => addEntry(cat, id));
    });
    // 未命中分类建议的拉取模型默认归入 LLM 列，确保不丢失任何上游模型。
    lastFetchedAll.forEach(id => {
        const clean = String(id || '').trim();
        if(clean && !seenIds.has(clean)) addEntry('chat', clean);
    });
    pickerInitialStateJson = JSON.stringify(pickerState);
    const overlay = document.getElementById('modelPickerOverlay');
    overlay.style.display = 'flex';
    renderModelPicker();
    // 异步目录响应开窗不经过同步触发控件，立即把键盘焦点送入模态框。
    overlay.querySelector('[data-picker-close]')?.focus({preventScroll: true});
}
function closeModelPicker(){
    if(JSON.stringify(pickerState) !== pickerInitialStateJson && !window.confirm('放弃尚未应用的模型选择？')) return;
    document.getElementById('modelPickerOverlay').style.display = 'none';
}
function renderModelPicker(){
    const item = provider();
    const groups = { image: [], video: [], audio: [], chat: [] };
    const totals = { all: 0, image: 0, video: 0, audio: 0, chat: 0 };
    const selecteds = { all: 0, image: 0, video: 0, audio: 0, chat: 0 };
    Object.values(pickerState.entries).forEach(entry => {
        if(!groups[entry.cat]) return;
        groups[entry.cat].push(entry);
        totals[entry.cat]++;
        totals.all++;
        if(pickerState.selected[entry.key]){
            selecteds[entry.cat]++;
            selecteds.all++;
        }
    });
    PICKER_COLUMN_ORDER.forEach(cat => {
        groups[cat].sort((a, b) => compareModelsNewestFirst(
            modelDisplayName(a.id, item, cat) || a.id,
            modelDisplayName(b.id, item, cat) || b.id,
            cat
        ));
    });
    const activeCols = PICKER_COLUMN_ORDER.filter(cat => groups[cat].length > 0);
    pickerVisibleKeys = [];
    document.getElementById('pickerCount').textContent = `共 ${totals.all} 个模型 · ${activeCols.length} 个分类`;
    const colsHtml = activeCols.map(cat => {
        const rowsHtml = groups[cat].map(entry => {
            const index = pickerVisibleKeys.length;
            pickerVisibleKeys.push(entry.key);
            const checked = Boolean(pickerState.selected[entry.key]);
            const label = modelDisplayName(entry.id, item, cat);
            const description = modelDescription(entry.id, item, cat);
            const showRawId = !description && label && label !== entry.id && String(item?.protocol || '').toLowerCase() !== 'jimeng';
            const subtitle = description || (showRawId ? entry.id : '');
            const rowTitle = description ? `${label || entry.id} · ${description}` : (label || entry.id);
            return `
                <button type="button" class="btn-segmented-item picker-row ${checked?'has-sel':''}" data-picker-index="${index}" data-picker-cat="${cat}" data-model-id="${escapeAttr(entry.id)}" aria-pressed="${checked}" onclick="togglePickerRowByIndex(${index})">
                    <span class="picker-checkbox ${checked?'checked':''}" aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
                    </span>
                    <span class="picker-model-name" title="${escapeAttr(rowTitle)}">
                        <span class="picker-model-label">${escapeHtml(label || entry.id)}</span>
                        ${subtitle ? `<span class="${description ? 'picker-model-desc' : 'picker-model-id'}">${escapeHtml(subtitle)}</span>` : ''}
                    </span>
                </button>
            `;
        }).join('');
        const allSelected = totals[cat] > 0 && selecteds[cat] === totals[cat];
        const partialSelected = selecteds[cat] > 0 && selecteds[cat] < totals[cat];
        const selectAllState = allSelected ? 'true' : (partialSelected ? 'mixed' : 'false');
        return `
            <section class="picker-col" data-picker-col="${cat}" aria-label="${PICKER_COLUMN_LABELS[cat]}模型列表">
                <div class="picker-col-head">
                    <span class="picker-col-title-wrap">
                        <span class="picker-col-title">${PICKER_COLUMN_LABELS[cat]}</span>
                        <button type="button" class="picker-select-all" data-picker-select-all="${cat}" role="checkbox" aria-checked="${selectAllState}" aria-label="全选${PICKER_COLUMN_LABELS[cat]}模型" title="${allSelected ? '取消全选' : '全选'}" onclick="togglePickerCategory('${cat}')">
                            <span class="picker-checkbox" aria-hidden="true">
                                <svg class="picker-check-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
                                <svg class="picker-check-dash" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><line x1="6" y1="12" x2="18" y2="12"></line></svg>
                            </span>
                        </button>
                    </span>
                    <span class="picker-col-count">${selecteds[cat]}/${totals[cat]}</span>
                </div>
                <div class="picker-col-list">${rowsHtml}</div>
            </section>
        `;
    }).join('');
    document.getElementById('pickerList').innerHTML = activeCols.length
        ? `<div class="picker-columns" data-col-count="${activeCols.length}" style="--picker-cols:${activeCols.length}">${colsHtml}</div>`
        : `<div style="padding:32px;text-align:center;color:var(--faint);font-size:var(--gw-type-body-sm)">暂无可用模型</div>`;
    // 底部汇总（仅展示有拉取结果的分类）
    const sumMap = [
        ['image', 'sumImage', '图像'],
        ['video', 'sumVideo', '视频'],
        ['audio', 'sumAudio', '音频'],
        ['chat', 'sumChat', 'LLM'],
    ];
    sumMap.forEach(([cat, elId, title]) => {
        const el = document.getElementById(elId);
        if(!el) return;
        el.hidden = totals[cat] === 0;
        el.textContent = `${title} ${selecteds[cat]}`;
        el.classList.toggle('picker-sum-chip-empty', selecteds[cat] === 0);
    });
    const sumUnsel = document.getElementById('sumUnsel');
    if(sumUnsel){ sumUnsel.textContent = `未选 ${totals.all - selecteds.all}`; }
}
function togglePickerRow(key){
    if(!pickerState.entries[key]) return;
    pickerState.selected[key] = !pickerState.selected[key];
    syncModelPickerSelection();
}
function syncModelPickerSelection(){
    const totals = { image: 0, video: 0, audio: 0, chat: 0, all: 0 };
    const selecteds = { image: 0, video: 0, audio: 0, chat: 0, all: 0 };
    Object.values(pickerState.entries).forEach(entry => {
        if(!PICKER_COLUMN_ORDER.includes(entry.cat)) return;
        totals[entry.cat]++;
        totals.all++;
        if(pickerState.selected[entry.key]){
            selecteds[entry.cat]++;
            selecteds.all++;
        }
    });
    document.querySelectorAll('#pickerList [data-picker-index]').forEach(row => {
        const key = pickerVisibleKeys[Number(row.dataset.pickerIndex)];
        const checked = Boolean(key && pickerState.selected[key]);
        row.classList.toggle('has-sel', checked);
        row.setAttribute('aria-pressed', String(checked));
        const box = row.querySelector('.picker-checkbox');
        if(box) box.classList.toggle('checked', checked);
    });
    PICKER_COLUMN_ORDER.forEach(cat => {
        const selectAll = document.querySelector(`#pickerList [data-picker-select-all="${cat}"]`);
        if(selectAll){
            const allSelected = totals[cat] > 0 && selecteds[cat] === totals[cat];
            const partialSelected = selecteds[cat] > 0 && selecteds[cat] < totals[cat];
            selectAll.setAttribute('aria-checked', allSelected ? 'true' : (partialSelected ? 'mixed' : 'false'));
            selectAll.title = allSelected ? '取消全选' : '全选';
        }
        const countEl = document.querySelector(`#pickerList [data-picker-col="${cat}"] .picker-col-count`);
        if(countEl) countEl.textContent = `${selecteds[cat]}/${totals[cat]}`;
    });
    const sumMap = [
        ['image', 'sumImage', '图像'],
        ['video', 'sumVideo', '视频'],
        ['audio', 'sumAudio', '音频'],
        ['chat', 'sumChat', 'LLM'],
    ];
    sumMap.forEach(([cat, elId, title]) => {
        const el = document.getElementById(elId);
        if(!el) return;
        el.hidden = totals[cat] === 0;
        el.textContent = `${title} ${selecteds[cat]}`;
        el.classList.toggle('picker-sum-chip-empty', selecteds[cat] === 0);
    });
    const sumUnsel = document.getElementById('sumUnsel');
    if(sumUnsel){ sumUnsel.textContent = `未选 ${totals.all - selecteds.all}`; }
}
function togglePickerCategory(cat){
    const entries = Object.values(pickerState.entries).filter(entry => entry.cat === cat);
    if(!entries.length) return;
    const allSelected = entries.every(entry => pickerState.selected[entry.key]);
    entries.forEach(entry => { pickerState.selected[entry.key] = !allSelected; });
    syncModelPickerSelection();
    document.querySelector(`[data-picker-select-all="${cat}"]`)?.focus({preventScroll:true});
}
function togglePickerRowByIndex(index){
    const key = pickerVisibleKeys[index];
    if(typeof key !== 'string') return;
    togglePickerRow(key);
    document.querySelector(`[data-picker-index="${index}"]`)?.focus({preventScroll:true});
}
function applyModelPicker(){
    const item = provider(); if(!item) return;
    const picked = { image: [], video: [], audio: [], chat: [] };
    const modelNames = {};
    PICKER_COLUMN_ORDER.forEach(cat => {
        const entries = Object.values(pickerState.entries)
            .filter(entry => entry.cat === cat && pickerState.selected[entry.key])
            .sort((a, b) => compareModelsNewestFirst(
                modelDisplayName(a.id, item, cat) || a.id,
                modelDisplayName(b.id, item, cat) || b.id,
                cat
            ));
        entries.forEach(entry => {
            picked[cat].push(entry.id);
            const label = modelDisplayName(entry.id, item, cat);
            if(label && label !== entry.id && !modelNames[entry.id]) modelNames[entry.id] = label;
        });
    });
    item.image_models = picked.image;
    item.video_models = picked.video;
    item.audio_models = picked.audio;
    item.chat_models = picked.chat;
    item.model_names = modelNames;
    item._pickerApplied = true;
    renderModels('image'); renderModels('video'); renderModels('audio'); renderModels('chat');
    updateModelTabCounts(item);
    selectModelTab(activeModelTab);
    renderMsLoras();
    updateDirtyState();
    const parts = [
        `图像 ${picked.image.length}`,
        `视频 ${picked.video.length}`,
        ...(picked.audio.length ? [`音频 ${picked.audio.length}`] : []),
        `LLM ${picked.chat.length}`,
    ];
    setStatus(`已应用 · ${parts.join(' / ')}，点保存生效`);
    pickerInitialStateJson = JSON.stringify(pickerState);
    window.FloatingDismissal.closeSurface(document.getElementById('modelPickerOverlay'));
}
