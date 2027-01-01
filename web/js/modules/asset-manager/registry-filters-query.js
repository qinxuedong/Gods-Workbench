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

import {renderProvenanceChain} from './provenance.js';
import {workflowCategoryId} from './workflow-assets.js';
import {gwCall} from './domain-gate.js';
import {DEFAULT_LOCAL_LIBRARY_NAME, GOVERNANCE_SUGGESTION_GROUPS} from './registry-constants.js';
import {isIndexTerminalStatusText} from './registry-filters-board.js';
import {canAddRegistryAssetToCanvas, registryAssetExtension, workflowProvenanceLinks} from './registry-filters-group.js';
import {workflowCategories} from './registry-filters-structure.js';
import {VLM_UNCONFIGURED_ERROR_CODES, promptLibraries, storageCleanName, topbarToneForStatus} from './registry-helpers.js';
import {root} from './registry-session.js';
import {activeLocalUploadClassFilter, activeWorkflowCategoryId, activeWorkflowLibraryId, registryAssets, registryDetail, selectedProjectEntityId, selectedRegistryAssetId} from './registry-state-group.js';
import {activeIndexJobState, activeProjectId, activeTab, assetViewRenderSeq, assetViewTopbarSnapshot, fontsTopbarObserver, lightboxPanState, registryPrincipal, registryQuery, setAssetQuery, setCanvasAssetQuery, setFontsTopbarObserver, setLastFontsTopbarSubtitle, setLightboxPanState, setLocalQuery, setLocalUploadQuery, setPromptQuery, setRegistryQueryValue, setRegistrySortManualForQuery, setTouchbarReportRevision, setTouchbarReportTimer, setWorkflowQuery, storageSettingsState, touchbarReportRevision, touchbarReportTimer} from './registry-state-structure.js';
import {governanceSuggestionsData, governanceSuggestionsError, governanceSuggestionsLoading, localAssets, localLibraries, registryPrincipalLoading, setLocalLibraries} from './registry-state.js';
import {localUploadClassEntries} from './registry-tree-folder.js';

function touchbarStableId(value){
    const id = String(value == null ? '' : value).trim();
    return /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/.test(id) ? id : '';
}
const ASSET_FONT_PREVIEW_ZH = `观自在菩萨，行深般若波罗蜜多时照见五蕴皆空，度一切苦厄。

舍利子，色不异空，空不异色。色即是空，空即是色。受想行识，亦复如是。

舍利子，是诸法空相，不生不灭。不垢不净，不增不减。是故空中无色，无受想行识。无眼耳鼻舌身意，无色声香味触法。无眼界，乃至无意识界。无无明，亦无无明尽。乃至无老死，亦无老死尽。无苦集灭道，无智亦无得，以无所得故。

菩提萨埵，依般若波罗蜜多故。心无挂碍，无挂碍故，无有恐怖。远离颠倒梦想，究竟涅槃。

三世诸佛，依般若波罗蜜多故。得阿耨多罗三藐三菩提。

故知般若波罗蜜多。是大神咒，是大明咒，是无上咒。是无等等咒，能除一切苦，真实不虚。

故说般若波罗蜜多咒。即说咒曰，揭谛揭谛，波罗揭谛。波罗僧揭谛，菩提萨婆诃。`;
const ASSET_FONT_PREVIEW_EN = `Never give up,

Never lose hope.

Always have faith,

It allows you to cope.

Trying times will pass,

As they always do.

Just have patience,

Your dreams will come true.

So put on a smile,

You'll live through your pain.

Know it will pass,

And strength you will gain.`;
function announceTopbarStatus(value, options = {}){
    // 内嵌 iframe 内经 parent 访问外壳统一入口；跨域或无入口时静默回退（由调用方写 DOM）。
    try {
        const win = window.parent !== window ? window.parent : window;
        const bus = win.GWTopbarStatus;
        if (!bus) return false;
        const idleText = bus.snapshot?.()?.idleText || '准备就绪';
        const classified = typeof bus.classify === 'function'
            ? bus.classify(value, {...options, idleText})
            : {
                phase: options?.phase || (!value || value === idleText ? 'idle' : 'done'),
                tone: options?.tone || topbarToneForStatus(value),
            };
        if (classified.phase === 'idle' && typeof bus.clear === 'function') {
            bus.clear();
            return Boolean(bus.snapshot?.());
        }
        if (typeof bus.announce === 'function') {
            return Boolean(bus.announce(value, {
                tone: classified.tone,
                phase: classified.phase === 'idle' ? 'done' : classified.phase,
            }));
        }
    } catch(_) {}
    return false;
}
function storageExtraDefaultName(path='', index=0){
    const name = String(path || '').replace(new RegExp('\\\\', 'g'), '/').split('/').filter(Boolean).pop();
    return storageCleanName(name, `\u76ee\u5f55 ${index + 2}`);
}
function canManageProjectWorkspaceSettings(){
    if(registryPrincipalLoading) return false;
    const role = String(registryPrincipal?.role || '').trim().toLowerCase();
    return Boolean(registryPrincipal?.local_mode) || role === 'admin';
}
const PROJECT_DIRECTORY_TEMPLATE_RESERVED_NAMES = new Set([
    'con', 'prn', 'aux', 'nul',
    ...Array.from({length:9}, (_, index) => `com${index + 1}`),
    ...Array.from({length:9}, (_, index) => `lpt${index + 1}`),
]);
const PROJECT_DIRECTORY_TEMPLATE_FILE_SUFFIXES = new Set([
    '.7z', '.bat', '.bash', '.bin', '.bz2', '.cjs', '.cmd', '.com', '.css', '.csv',
    '.dll', '.doc', '.docx', '.exe', '.fish', '.gz', '.htm', '.html', '.jar', '.jpeg',
    '.jpg', '.js', '.json', '.lua', '.md', '.mjs', '.msi', '.pdf', '.php', '.pl', '.png',
    '.ps1', '.psm1', '.py', '.pyw', '.rb', '.sh', '.svg', '.tar', '.tgz', '.toml', '.ts',
    '.tsx', '.txt', '.vbe', '.vbs', '.xml', '.yaml', '.yml', '.zip', '.zsh',
]);
function activeWorkflowCategory(){
    const cats = workflowCategories();
    return cats.find(cat => workflowCategoryId(cat) === activeWorkflowCategoryId && cat.__libraryId === activeWorkflowLibraryId)
        || cats.find(cat => workflowCategoryId(cat) === activeWorkflowCategoryId)
        || cats[0]
        || null;
}
function localObjectUrl(item){
    // 共享文件夹素材直接走后端 URL（局域网也可访问），不再用 createObjectURL
    return item?.url || '';
}
function reorderLocalLibraries(sourceId, targetId){
    if(!sourceId || !targetId || sourceId === targetId) return false;
    const list = localLibraries.slice();
    const from = list.findIndex(item => item.id === sourceId);
    const to = list.findIndex(item => item.id === targetId);
    if(from < 0 || to < 0) return false;
    const [item] = list.splice(from, 1);
    list.splice(to, 0, item);
    setLocalLibraries(list);
    storageSettingsState.localLibraries = list.slice();
    return true;
}
function findPromptItem(id){
    for(const lib of promptLibraries()) for(const item of lib.items || []) if(item.id === id) return item;
    return null;
}
function governanceSuggestionEntries(){
    const suggestions = governanceSuggestionsData?.suggestions || {};
    return GOVERNANCE_SUGGESTION_GROUPS.flatMap(group => (
        (Array.isArray(suggestions[group.id]) ? suggestions[group.id] : []).map(entry => ({...entry, kind:group.id}))
    ));
}
function embeddedTopbarPresent(){
    // 判重不只看 class 名：顶栏两个节点各打专属标记，避免与其它面板同名 class 混淆。
    return Boolean(root.querySelector('[data-asset-view-topbar]'));
}
function updateSearchQueryFromInput(id, value){
    if(id === 'registrySearch'){
        const prevHasQuery = Boolean(registryQuery.trim());
        setRegistryQueryValue(value || '');
        const nextHasQuery = Boolean(registryQuery.trim());
        if(prevHasQuery !== nextHasQuery) ((__gw_new) => (setRegistrySortManualForQuery(__gw_new), __gw_new))(false);
    }
    else if(id === 'assetSearch') ((__gw_new) => (setAssetQuery(__gw_new), __gw_new))(value || '');
    else if(id === 'workflowSearch') ((__gw_new) => (setWorkflowQuery(__gw_new), __gw_new))(value || '');
    else if(id === 'promptSearch') ((__gw_new) => (setPromptQuery(__gw_new), __gw_new))(value || '');
    else if(id === 'localSearch') ((__gw_new) => (setLocalQuery(__gw_new), __gw_new))(value || '');
    else if(id === 'localUploadSearch') ((__gw_new) => (setLocalUploadQuery(__gw_new), __gw_new))(value || '');
    else if(id === 'canvasAssetSearch') ((__gw_new) => (setCanvasAssetQuery(__gw_new), __gw_new))(value || '');
}
function findLocalUpload(id){
    return (localAssets || []).find(it => it.id === id) || null;
}
function activeLocalUploadClassEntry(){
    return localUploadClassEntries().find(entry => entry.key === activeLocalUploadClassFilter) || null;
}
const REGISTRY_ASSET_CATEGORY_EXTENSIONS = Object.freeze({
    image:new Set(['jpg','jpeg','png','gif','webp','bmp','tif','tiff','heic','heif','avif','raw','svg','eps','psd','ai','cdr','hdr','exr']),
    video:new Set(['mp4','mov','mkv','avi','webm','m4v','flv','wmv','ts']),
    audio:new Set(['mp3','wav','flac','aac','ogg','m4a','aiff','aif','wma','opus']),
    document:new Set(['txt','csv','tsv','json','xml','html','htm','md','markdown','rtf','doc','docx','odt','ppt','pptx','odp','xls','xlsx','ods','pdf','srt','vtt','yaml','yml','ass','ssa']),
    model:new Set(['stl','3mf','obj','fbx','gltf','glb','usd','usdz','step','stp','iges','igs','dxf','ply','3ds','dae','ifc','wrl','vrml','blend','c4d','max','ma','mb','ckpt','safetensors','pt','pth','onnx','gguf']),
    font:new Set(['ttf','otf','ttc','otc','woff','woff2']),
    lut:new Set(['cube']),
});
function disconnectFontsTopbarObserver(){
    if(fontsTopbarObserver){
        try{ fontsTopbarObserver.disconnect(); }catch(_){}
        setFontsTopbarObserver(null);
    }
}
function decrementFacetEntry(list, matcher){
    if(!Array.isArray(list)) return;
    list.forEach(entry => {
        if(entry && matcher(entry) && Number.isFinite(Number(entry.count))){
            entry.count = Math.max(0, Number(entry.count) - 1);
        }
    });
}
function resolveEffectiveStatusOptions(text='准备就绪', options={}){
    const opts = (options && typeof options === 'object') ? {...options} : {};
    const rawText = typeof text === 'string' ? text.trim() : '';
    const isEnrichProgress = /已入库，补齐中/.test(rawText);
    const isIndexSticky = Boolean(opts.indexSticky) || isEnrichProgress;
    const isTerminalRelease = Boolean(opts.forceClearIndex) || isIndexTerminalStatusText(rawText);
    if(isTerminalRelease){
        if(!opts.phase) opts.phase = 'done';
        return opts;
    }
    if(isIndexSticky || activeIndexJobState){
        opts.phase = 'progress';
        return opts;
    }
    return opts;
}
function normalizedImageEditVersions(values=[]){
    const edits=(Array.isArray(values) ? values : []).filter(version=>String(version.metadata?.version_type || '')==='image_edit' || Boolean(version.edit && !version.is_original && version.id!=='original'));
    const chronological=[...edits].sort((left,right)=>Number(left.created_at||0)-Number(right.created_at||0) || Number(left.version_number||0)-Number(right.version_number||0));
    return chronological.map((version,index)=>({
        ...version,
        version_number:Number(version.edit_version_number || version.metadata?.edit_version_number || (version.storage_version_number != null ? version.version_number : 0) || index+1),
        is_hidden:Boolean(version.is_hidden),
    })).sort((left,right)=>Number(right.version_number||0)-Number(left.version_number||0));
}
function renderDetailProvenanceOrOriginal(item){
    const workflowHtml = workflowProvenanceLinks(item);
    const chainHtml = renderProvenanceChain(item);
    if(workflowHtml || chainHtml) return `${workflowHtml}${chainHtml}`;
    return '<div class="registry-detail-block asset-detail-provenance-empty" data-detail-provenance-status="original"><strong>派生溯源</strong><span>当前为原始导入文件</span></div>';
}
function extractApiErrorCode(err){
    return String(err?.code || err?.detail?.code || '').trim().toUpperCase();
}
function openVisualSearchSettings(){
    const targetUrl = '/static/pages/settings.html?section=smart-search';
    if(typeof window !== 'undefined' && window.location){
        if(window.top && window.top !== window){
            try { window.top.location.href = targetUrl; return; } catch(_) {}
        }
        window.location.href = targetUrl;
    }
}
function findMatchedVideoSegment(item, query=''){
    const segments = item?.metadata?.video_segments || item?.video_segments;
    if(!Array.isArray(segments) || !segments.length) return null;
    const q = String(query || '').trim().toLowerCase();
    if(!q) return null;
    const matched = segments.find(s => {
        const tags = Array.isArray(s.tags) ? s.tags : [];
        return tags.some(t => String(t).toLowerCase().includes(q))
            || (s.summary && String(s.summary).toLowerCase().includes(q));
    });
    return matched || null;
}
function beginLightboxPan(event){
    const image = event.target.closest?.('.asset-lightbox-image');
    const overlay = event.target.closest?.('.asset-lightbox');
    if(!image || !overlay) return;
    const scale = Number(overlay.dataset.scale || 1);
    if(scale <= 1.01) return;
    event.preventDefault();
    setLightboxPanState({
        overlay,
        pointerId:event.pointerId,
        startX:event.clientX,
        startY:event.clientY,
        originX:Number(overlay.dataset.x || 0),
        originY:Number(overlay.dataset.y || 0)
    });
    image.setPointerCapture?.(event.pointerId);
    overlay.classList.add('dragging');
}
function updateLightboxPan(event){
    if(!lightboxPanState || event.pointerId !== lightboxPanState.pointerId) return;
    const {overlay, startX, startY, originX, originY} = lightboxPanState;
    overlay.dataset.x = String(originX + event.clientX - startX);
    overlay.dataset.y = String(originY + event.clientY - startY);
    gwCall('preview', 'applyLightboxTransform', overlay);
}
function endLightboxPan(event){
    if(!lightboxPanState || event.pointerId !== lightboxPanState.pointerId) return;
    lightboxPanState.overlay?.classList.remove('dragging');
    setLightboxPanState(null);
}
function currentCoverflowSpaceMedia(){
    const slide=document.querySelector('[data-gw-coverflow-slide].is-current');
    return slide?.querySelector('video[data-gw-coverflow-media="video"]')
        || slide?.querySelector('audio[data-gw-coverflow-media="audio"]')
        || null;
}
function reportAssetTouchbarContext(){
    if(window.parent === window) return;
    const asset = selectedRegistryAssetId
        ? (registryDetail || registryAssets.find(item => item.id === selectedRegistryAssetId) || null)
        : null;
    const assetId = touchbarStableId(asset?.id);
    const projectId = touchbarStableId(activeProjectId);
    const entityId = touchbarStableId(selectedProjectEntityId);
    try {
        window.parent.postMessage({
            type:'gw-touchbar-capabilities',
            version:1,
            revision:((__gw_new) => (setTouchbarReportRevision(__gw_new), __gw_new))(touchbarReportRevision + 1),
            page:'asset-manager',
            context:{...(projectId ? {project_id:projectId} : {}), ...(entityId ? {entity_id:entityId} : {}), ...(assetId ? {asset_id:assetId} : {})},
            selection:assetId ? {type:'asset', id:assetId, label:String(asset?.name || '').slice(0,100), status:String(asset?.status || '').slice(0,36)} : null,
            actions:assetId
                ? [{action_id:'asset.open-detail'}, ...(canAddRegistryAssetToCanvas() ? [{action_id:'asset.add-to-canvas'}] : [])]
                : [],
        }, location.origin);
    } catch(_) {}
}
function storageExtraLocalEntries(){
    const entries = Array.isArray(storageSettingsState.extraLocalEntries) ? storageSettingsState.extraLocalEntries : [];
    if(entries.length){
        return entries.map((entry, index) => ({
            id:String(entry.id || entry.kind || `local_extra_${index}`),
            kind:String(entry.kind || entry.id || `local_extra_${index}`),
            name:storageCleanName(entry.name, storageExtraDefaultName(entry.path, index)),
            path:String(entry.path || '').trim()
        }));
    }
    return (Array.isArray(storageSettingsState.extraLocalDirs) ? storageSettingsState.extraLocalDirs : [])
        .map((path, index) => ({id:`local_extra_${index}`, kind:`local_extra_${index}`, name:storageExtraDefaultName(path, index), path:String(path || '').trim()}));
}
function governanceSuggestionTotal(){
    return governanceSuggestionEntries().length;
}
function updateAssetViewTopbarSubtitle(seq, subtitle){

    if(seq !== assetViewRenderSeq || activeTab !== 'fonts') return;
    const text = String(subtitle ?? ''); if(text && text !== '正在读取字库索引…' && text !== '字体库加载失败') ((__gw_new) => (setLastFontsTopbarSubtitle(__gw_new), __gw_new))(text);
    if(assetViewTopbarSnapshot?.seq === seq) assetViewTopbarSnapshot.subtitle = text;
    if(!document.documentElement.classList.contains('vault-shell-embedded')) return;
    if(!embeddedTopbarPresent()) return;
    const node = root.querySelector('.content-heading span');
    if(node && node.textContent !== text) node.textContent = text;
}
function registryAssetCategory(item={}){
    const extension = registryAssetExtension(item);
    for(const [category, extensions] of Object.entries(REGISTRY_ASSET_CATEGORY_EXTENSIONS)){
        if(extensions.has(extension)) return category;
    }
    const kindHints = [item.kind, item.media_type, item.type].map(value => String(value || '').toLowerCase());
    if(kindHints.includes('text')) return 'document';
    for(const category of ['image','video','audio','document','model','font','lut']){
        if(kindHints.includes(category)) return category;
    }
    return 'other';
}
function isVlmUnconfiguredError(err){
    return VLM_UNCONFIGURED_ERROR_CODES.has(extractApiErrorCode(err));
}
function scheduleAssetTouchbarReport(){
    clearTimeout(touchbarReportTimer);
    setTouchbarReportTimer(setTimeout(reportAssetTouchbarContext, 0));
}
function storageLocalLibraryNames(){
    const names = {...(storageSettingsState.localLibraryNames || {})};
    names.local = storageCleanName(names.local, DEFAULT_LOCAL_LIBRARY_NAME);
    storageExtraLocalEntries().forEach((entry, index) => { names[entry.id] = storageCleanName(entry.name, storageExtraDefaultName(entry.path, index)); });
    return names;
}
function governanceTriggerLabel(){
    if(governanceSuggestionsError?.status === 403) return '治理建议：需要治理权限，打开查看';
    if(governanceSuggestionsError) return '治理建议读取失败，打开查看错误并重试';
    if(governanceSuggestionsLoading) return '治理建议正在加载';
    if(!governanceSuggestionsData) return '打开治理建议';
    return '治理建议，待处理 ' + governanceSuggestionTotal() + ' 条';
}
function registryVisualType(item={}){
    const category = registryAssetCategory(item);
    return category === 'document' ? 'text' : category;
}

export { ASSET_FONT_PREVIEW_EN, ASSET_FONT_PREVIEW_ZH, PROJECT_DIRECTORY_TEMPLATE_FILE_SUFFIXES };
export { PROJECT_DIRECTORY_TEMPLATE_RESERVED_NAMES, activeLocalUploadClassEntry, activeWorkflowCategory };
export { announceTopbarStatus, beginLightboxPan, canManageProjectWorkspaceSettings, currentCoverflowSpaceMedia };
export { decrementFacetEntry, disconnectFontsTopbarObserver, embeddedTopbarPresent, endLightboxPan };
export { extractApiErrorCode, findLocalUpload, findMatchedVideoSegment, findPromptItem, governanceSuggestionTotal };
export { governanceTriggerLabel, isVlmUnconfiguredError, localObjectUrl, normalizedImageEditVersions };
export { openVisualSearchSettings, registryAssetCategory, registryVisualType, renderDetailProvenanceOrOriginal };
export { reorderLocalLibraries, resolveEffectiveStatusOptions, scheduleAssetTouchbarReport, storageExtraDefaultName };
export { storageExtraLocalEntries, storageLocalLibraryNames, touchbarStableId, updateAssetViewTopbarSubtitle };
export { updateLightboxPan, updateSearchQueryFromInput };
