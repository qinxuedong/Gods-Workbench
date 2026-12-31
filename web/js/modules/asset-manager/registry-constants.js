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

const sourceTagMeta = { defs: [], defaults: {}, ids: [], idSet: new Set(), tagId: '', tagLabel: '' };
function configureSourceTagMeta(cfg){
    sourceTagMeta.defs = cfg.defs;
    sourceTagMeta.defaults = cfg.defaults;
    sourceTagMeta.ids = cfg.defs.map(item => item.id);
    sourceTagMeta.idSet = new Set(sourceTagMeta.ids);
    sourceTagMeta.tagId = cfg.tagId;
    sourceTagMeta.tagLabel = cfg.tagLabel;
}
const CLIENT_SETTING_KEY_UPLOAD_SOURCE = 'upload_source_dir';
const SIGNAL_FLOW_ACCENT_FALLBACK = '#69d6ff';
const LOCAL_CAPTION_SETTINGS_KEY = 'asset_manager_local_caption_settings_v1';
const ASSET_REGISTRY_VIEW_SETTINGS_KEY = 'asset_registry_view_settings_v2';
const ASSET_REGISTRY_CUSTOM_GROUPS_KEY = 'asset_registry_custom_groups_v1';
const ASSET_REGISTRY_DETAIL_COLLAPSED_KEY = 'asset_registry_detail_collapsed_v1';
const ASSET_REGISTRY_DETAIL_WIDTH_KEY = 'asset_registry_detail_width_v1';
const ASSET_DETAIL_INSPECTOR_COLLAPSED_KEY = 'asset_detail_inspector_collapsed_v1';
const ASSET_DETAIL_FONT_PANEL_KEY = 'asset_detail_font_panel_v1';
const ASSET_DETAIL_FONT_LIST_COLLAPSED_KEY = 'asset_detail_font_list_collapsed_v1';
const ASSET_DETAIL_MEDIA_LIBRARY_COLLAPSED_KEY = 'asset_detail_media_library_collapsed_v1';
const ASSET_DETAIL_MEDIA_LIBRARY_SIZE_KEY = 'asset_detail_media_library_size_v1';
const ASSET_DETAIL_MEDIA_LIBRARY_WIDTH_KEY = 'asset_detail_media_library_width_v1';
const ASSET_DETAIL_MEDIA_MINIMAP_VISIBLE_KEY = 'asset_detail_media_minimap_visible_v1';
const ASSET_LIBRARY_FOLDER_COLLAPSED_KEY = 'asset_library_folder_collapsed_v1';
const ASSET_LIBRARY_FOLDER_HIDDEN_KEY = 'asset_library_folder_hidden_v1';
const ASSET_REGISTRY_RECYCLE_CONFIRM_KEY = 'asset_registry_recycle_skip_confirm_v1';
const ASSET_REGISTRY_RECYCLE_SETUP_KEY = 'gw_recycler_setup_done';
const ASSET_REGISTRY_RECYCLE_MODE_KEY = 'gw_recycler_mode';
const PROMPT_SOURCE_SETTINGS_KEY = 'prompt_source_settings_v1';
const ASSET_RACK_COLLAPSED_KEY = 'asset_registry_rack_collapsed_v2';
const ASSET_RACK_EXPANDED_KEY = 'asset_registry_rack_expanded_v1';
const ASSET_RACK_KNOWN_ROOTS_KEY = 'asset_registry_rack_known_roots_v1';
const ASSET_RACK_ROOT_KEY = '__root__';
const assetOrganizeUndoStack = [];
const ASSET_ORGANIZE_UNDO_LIMIT = 20;
const VERSION_CONFLICT_MESSAGE = '内容已变化，请刷新';
const REGISTRY_CARD_SIZE = { min: 96, max: 360, fallback: 176, presets: { small: 126, medium: 176, large: 244 } };
const REGISTRY_PAGE_SIZE = 1500;
const REGISTRY_CACHE_REVISION_FIELD = '__revision';
const REGISTRY_STATUS_MERGE_BUDGET_MS = 250;
const REGISTRY_STRUCTURE_QUERY_CHUNK_SIZE = 500;
const REGISTRY_CACHE_MAX_SIZE = 20;
const REGISTRY_PREVIEW_ROOT_MARGIN = '96px 0px';
const REGISTRY_PREVIEW_SCROLL_AHEAD_COUNT = 20;
const REGISTRY_PREVIEW_SCROLL_PRELOAD_INTERVAL_MS = 120;
const REGISTRY_PREVIEW_CONCURRENCY = 8;
const REGISTRY_VIRTUAL_WINDOW_SIZE = 120;
const REGISTRY_VIRTUAL_OVERSCAN_ROWS = 3;
const REGISTRY_VIRTUAL_GAP = 10;
const REGISTRY_PREVIEW_PLACEHOLDER = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%221%22 height=%221%22/%3E';
const LOCAL_ASSET_PAGE_SIZE = 100;
const ASSET_LUT_PREVIEW_EXTENSIONS = ['cube'];
const ASSET_PREVIEW_RENDER_VERSION = '2026.08.01.5';
const ASSET_FONT_PREVIEW_ZH_LINE = '观自在菩萨，行深般若波罗蜜多时照见五蕴皆空，';
const ASSET_FONT_PREVIEW_LETTERS_UPPER = 'ABCDEFGHIJKLMNOP';
const ASSET_FONT_PREVIEW_LETTERS_LOWER = 'abcdefghijklmnop';
const ASSET_FONT_PREVIEW_NUMBERS = '0123456789';
const ASSET_FONT_PREVIEW_PUNCTUATION_ZH = '，。！？；：“”‘’（）《》【】';
const ASSET_BOARD_SETTINGS_KEY = 'asset_board_navigation_v1';
const ASSET_BOARD_MIGRATION_LOCK_KEY = 'gw_asset_board_migration_lock_v1';
const SYSTEM_ASSET_BOARDS = [
    {id:'registry', name:'资产总览', icon:'library-big', fixed:true, system:true},
    {id:'scripts', name:'剧本资产', icon:'file-text', system:true},
    {id:'projects', name:'项目制片', icon:'clapperboard', system:true},
    {id:'workflows', name:'工作流', icon:'workflow', system:true},
    {id:'prompts', name:'提示词', icon:'text-cursor-input', system:true},

    {id:'lut', name:'LUT 库', icon:'palette', system:true},

    {id:'fonts', name:'字体库', icon:'type', system:true},
    {id:'canvas-assets', name:'画布资产', icon:'layout-dashboard', system:true},
];
const SYSTEM_BOARD_RACK_TABS = ['scripts','projects','workflows','prompts','lut','fonts','canvas-assets'];
const SCRIPT_ASSET_STORAGE_KEY = 'gwb_script_assets_v1';
const MIGRATION_AUTH_CODES = ['PERMISSION_DENIED', 'ROOT_REMOVED'];
const MIGRATION_CANCELLED_CODES = ['USER_CANCELLED'];
const MIGRATION_PATH_CODES = ['RELATIVE_PATH', 'INVALID_PATH', 'NOT_PERMITTED', 'UNRESOLVED', 'UNKNOWN', 'ALIAS_SUGGESTION', 'ROOT_CONFIG_CHANGED', 'INDEX_JOB_FAILED'];
const MIGRATION_STATUS_CODES = ['INTERRUPTED', 'AUTH_REQUIRED'];
const THUMBNAIL_DIRECTORY_FIELD_KEY = 'thumbnail_cache';
const ALLOWED_ROOT_FIELD_KEY = 'allowed_root';
const THUMBNAIL_CACHE_EXCLUSION_HINT = '检测到缓存位于素材库内，系统已自动加入扫描排除名单，防止重复索引';
const STORAGE_KIND_LABELS = {upload:'\u4e0a\u4f20\u7d20\u6750', generated:'\u751f\u6210\u7d20\u6750', local:'\u672c\u5730\u7d20\u6750'};
const DEFAULT_LOCAL_LIBRARY_NAME = '\u672c\u5730\u7d20\u6750';
const PROJECT_DIRECTORY_TEMPLATE_TYPES = [
    {id:'film', label:'影片'},
    {id:'series', label:'剧集'},
    {id:'other', label:'其他'},
];
const THUMBNAIL_CACHE_BLOCK_CODES = ['CACHE_DIRECTORY_NOT_ALLOWED', 'CACHE_DIRECTORY_NOT_FOUND'];
const ASSET_CLASS_GROUPS = [
    {id:'environment', name:'环境', dims:['environment','scene','space','mood']},
    {id:'composition', name:'构图', dims:['composition']},
    {id:'lighting', name:'光影', dims:['lighting','color']},
    {id:'model', name:'模特', dims:['model','people']},
    {id:'subject', name:'主体', dims:['subject','objects','materials']},
    {id:'style', name:'风格', dims:['style','use_case','quality']},
    {id:'tags', name:'标签', dims:['tags']},
];
const ASSET_CLASSIFICATION_LABELS = {
    environment:'环境',
    scene:'场景',
    space:'空间',
    subject:'主体',
    model:'模特',
    people:'人物',
    style:'风格',
    lighting:'光影',
    color:'色彩',
    composition:'构图',
    mood:'氛围',
    use_case:'用途',
    objects:'物体',
    materials:'材质',
    quality:'质量',
    tags:'标签'
};
const AVATAR_SUPPORTED_PLATFORMS = ['apimart', 'volcengine'];
const AVATAR_PLATFORM_LABELS = {apimart:'APIMart', volcengine:'火山引擎'};
const LUT_THUMB_SAMPLE_WIDTH = 320;
const LUT_THUMB_SAMPLE_HEIGHT = 200;
const LUT_THUMB_CONCURRENCY = 2;
const registryLutThumbQueue = [];
const GOVERNANCE_SUGGESTION_KIND_LABELS = {
    naming:'命名建议',
    similar_names:'相似名（仅提示）',
    duplicate_files:'文件查重',
    duplicate_shots:'镜头查重',
    vector_duplicates:'向量近重',
    tagging:'受控打标',
};
const GOVERNANCE_SUGGESTION_GROUPS = [
    {id:'naming', label:'命名建议', icon:'text-search', description:'发现不符合统一命名要求的素材名称。', action:'打开素材后按命名规则改名，或确认系统给出的建议名称。'},
    {id:'similar_names', label:'相似名（仅提示）', icon:'scan-search', description:'发现规范化后名称相近的素材。', action:'打开素材人工核对后改名；此类仅作提示，不会自动合并。'},
    {id:'duplicate_files', label:'文件查重', icon:'files', description:'先按大小筛候选，再通过完整 SHA 确认内容一致；疑似条目核验后才可建立关联。', action:'疑似重复请先核验完整 SHA；完整 SHA 已确认后可建立重复关联。'},
    {id:'duplicate_shots', label:'镜头查重', icon:'film', description:'发现不同素材中内容相同的镜头片段。', action:'打开相关视频核对时间片段，确认后可建立镜头关联。'},
    {id:'vector_duplicates', label:'向量近重', icon:'scan-search', description:'发现向量相似度达到阈值的素材对。', action:'打开素材人工复核，确认后可建立近重关联。'},
    {id:'tagging', label:'受控打标', icon:'tags', description:'发现可映射到受控词表的自由标签。', action:'打开素材手动打标，或确认写入建议的受控标签。'},
];
const INBOX_KIND_LABELS = {
    image:'图片', video:'视频', audio:'音频', document:'文档', archive:'压缩包',
    workflow:'工作流', url:'链接', record:'仅记录', '未分类':'未分类',
};
const INBOX_SOURCE_LABELS = {
    inbox:'收集箱', collect_inbox:'浏览器收集', asset_library:'托管资产',
};
const REGISTRY_FILE_TYPE_LABELS = {
    jpg:'JPEG 图片', jpeg:'JPEG 图片', png:'PNG 图片', gif:'GIF 图片', webp:'WebP 图片', bmp:'BMP 图片',
    tiff:'TIFF 图片', tif:'TIFF 图片', heic:'HEIC 图片', heif:'HEIF 图片', avif:'AVIF 图片', raw:'RAW 图像',
    svg:'SVG 矢量图', eps:'EPS 矢量图', psd:'Photoshop 工程', ai:'Illustrator 工程', cdr:'CorelDRAW 工程',
    hdr:'HDR 图像', exr:'EXR 图像', cube:'Cube LUT 色彩查找表（.cube）',
    txt:'TXT 文本', csv:'CSV 表格', tsv:'TSV 表格', json:'JSON 文件', xml:'XML 文件', html:'HTML 文档', htm:'HTML 文档',
    md:'Markdown 文档', markdown:'Markdown 文档', rtf:'RTF 文档', doc:'Word 文档', docx:'Word 文档', odt:'OpenDocument 文档',
    ppt:'PowerPoint 演示文稿', pptx:'PowerPoint 演示文稿', odp:'OpenDocument 演示文稿',
    xls:'Excel 工作簿', xlsx:'Excel 工作簿', ods:'OpenDocument 工作簿',
    pdf:'PDF 文档', srt:'SRT 字幕', vtt:'WebVTT 字幕', zip:'ZIP 压缩包',
    ttf:'TrueType 字体', otf:'OpenType 字体', ttc:'TrueType 字体集', otc:'OpenType 字体集', woff:'Web 字体', woff2:'Web 字体',
    stl:'STL 模型', '3mf':'3MF 模型', obj:'OBJ 模型', fbx:'FBX 模型', gltf:'glTF 模型', glb:'GLB 模型', usd:'USD 模型',
    usdz:'USDZ 模型', step:'STEP 模型', stp:'STEP 模型', iges:'IGES 模型', igs:'IGES 模型', dxf:'DXF 模型', ply:'PLY 模型',
    '3ds':'3DS 模型', dae:'Collada 模型', ifc:'IFC 模型', wrl:'VRML 模型', vrml:'VRML 模型',
    blend:'Blender 工程', c4d:'Cinema 4D 工程', max:'3ds Max 工程', ma:'Maya ASCII 工程', mb:'Maya 工程', aep:'After Effects 工程',
    ckpt:'AI 模型权重', safetensors:'AI 模型权重', pt:'PyTorch 模型',
};
const REGISTRY_TAG_RECOMMENDATIONS = {
    image:['参考图','构图','角色','场景','材质','可商用'],
    video:['成片','素材','镜头','转场','待审核'],
    audio:['音乐','音效','环境音','配音','节奏点'],
    document:['脚本','方案','字幕','合同','说明'],
    text:['脚本','方案','字幕','说明'],
    model:['角色模型','场景模型','道具','材质','待优化'],
    font:['标题字','正文字','品牌字','可商用'],
    other:['参考','归档','待整理'],
};
// 原生 <select> 的系统下拉无法控制圆角、悬浮蓝底与焦点方框，
// 排序/分组改为自绘 listbox：胶囊整体是触发器，菜单圆角、金色悬浮态、无三角箭头。
const REGISTRY_SELECT_OPTIONS = {
    sort:[{value:'newest', label:'最近新增'}, {value:'oldest', label:'最早新增'}, {value:'name', label:'名称'}, {value:'size_desc', label:'大小降序'}],
    group:[{value:'none', label:'不分组'}, {value:'source', label:'素材来源'}, {value:'folder', label:'文件夹'}, {value:'custom', label:'自定义分组'}],
};
const REGISTRY_INDEX_POLL_VISIBLE_MS = 2500;
const REGISTRY_INDEX_POLL_IDLE_VISIBLE_MS = 5000;
const REGISTRY_INDEX_POLL_HIDDEN_MS = 12000;
const REGISTRY_INDEX_CHECKPOINT_SYNC_MS = 10000;
const REGISTRY_CARD_META_TAGS_STORAGE_KEY = 'asset_registry_card_meta_tags_v1';
const REGISTRY_CARD_META_CATEGORY_LABELS = {
    all: '全部',
    image: '图片',
    video: '视频',
    audio: '音频',
    document: '文档',
    model: '模型',
    other: '其他',
    lut: 'LUT',
};
const DETAIL_COPY_BTN_STYLE = 'margin-left:6px;padding:1px 6px;line-height:1.4;border:1px solid var(--line-2,var(--line));border-radius:4px;background:var(--panel);color:var(--text);cursor:pointer;vertical-align:middle;flex-shrink:0;white-space:nowrap;';
const ASSET_TREE_GROUP_LABELS = {
    episode:'剧集', scene:'场景', shot:'镜头', character:'角色', task:'任务',
};
const ASSET_TREE_STATE_KEY = 'gw.asset.tree.state';
const REGISTRY_MASONRY_SPAN_CACHE_LIMIT = 2048;
const AssetRegistryDefaultEntityTypes = [
    {id:'episode',name:'剧集'},{id:'scene',name:'场景'},{id:'shot',name:'镜头'},{id:'character',name:'角色'},{id:'task',name:'任务'}
];
const SMART_CANVAS_ASSET_INBOX_KEY = 'smart_canvas_asset_inbox';
const DETAIL_LUT_SAMPLE_WIDTH = 640;
const DETAIL_LUT_SAMPLE_HEIGHT = 360;
const DETAIL_MEDIA_LUT_VIDEO_WIDTH = 720;
const detailMediaLutListCache = {items:null, inflight:null};
const detailMediaLutDraw = {busy:new Set(), pending:new Set()};
const VIDEO_STORYBOARD_IMAGE_STYLE = 'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;display:block;';
const VIDEO_STORYBOARD_LARGE_STYLE = 'max-width:100%;max-height:calc(100vh - 132px);width:auto;height:auto;object-fit:contain;display:block;';
const DETAIL_MEDIA_CANVAS_GROUP_COLORS = ['#173a5e','#4b2142','#214f3a','#4a3420','#3b285f','#29464c'];
const ASSET_DETAIL_MEDIA_COVERFLOW_VISIBLE_KEY = 'gw:asset-detail-media-coverflow-visible';
const CLIENT_JXL_SUPPORT_STORAGE_KEY = 'gw.client_jxl_support.v1';
const JXL_SUPPORT_PROBE_URI = 'data:image/jxl;base64,/woIELASCAgQBABw';
const REGISTRY_PREVIEW_TIMEOUT_MS = 8000;
const REGISTRY_OVERVIEW_STAT_GAP = 8;
const REGISTRY_OVERVIEW_STAT_GAP_COUNT = 12;
const REGISTRY_SESSION_KEY = 'gw.registry.browse.session';
const REGISTRY_SNAPSHOT_KEY = 'gw_asset_registry_snapshot_v1';
const REGISTRY_ROUTE_PENDING_KEY = 'gw.registry.browse.route.pending';
const deferredDomainQueue = [];
const DEFERRED_DOMAIN_JOB_TIMEOUT_MS = 15000;
const REGISTRY_PREVIEW_IMAGE_CACHE_LIMIT = 256;
const ASSET_REGISTRY_GROUP_COLLAPSE_KEY = 'asset_registry_group_collapse_v1';

export { ALLOWED_ROOT_FIELD_KEY, ASSET_BOARD_MIGRATION_LOCK_KEY, ASSET_BOARD_SETTINGS_KEY };
export { ASSET_CLASSIFICATION_LABELS, ASSET_CLASS_GROUPS, ASSET_DETAIL_FONT_LIST_COLLAPSED_KEY };
export { ASSET_DETAIL_FONT_PANEL_KEY, ASSET_DETAIL_INSPECTOR_COLLAPSED_KEY };
export { ASSET_DETAIL_MEDIA_COVERFLOW_VISIBLE_KEY, ASSET_DETAIL_MEDIA_LIBRARY_COLLAPSED_KEY };
export { ASSET_DETAIL_MEDIA_LIBRARY_SIZE_KEY, ASSET_DETAIL_MEDIA_LIBRARY_WIDTH_KEY };
export { ASSET_DETAIL_MEDIA_MINIMAP_VISIBLE_KEY, ASSET_FONT_PREVIEW_LETTERS_LOWER, ASSET_FONT_PREVIEW_LETTERS_UPPER };
export { ASSET_FONT_PREVIEW_NUMBERS, ASSET_FONT_PREVIEW_PUNCTUATION_ZH, ASSET_FONT_PREVIEW_ZH_LINE };
export { ASSET_LIBRARY_FOLDER_COLLAPSED_KEY, ASSET_LIBRARY_FOLDER_HIDDEN_KEY, ASSET_LUT_PREVIEW_EXTENSIONS };
export { ASSET_ORGANIZE_UNDO_LIMIT, ASSET_PREVIEW_RENDER_VERSION, ASSET_RACK_COLLAPSED_KEY, ASSET_RACK_EXPANDED_KEY };
export { ASSET_RACK_KNOWN_ROOTS_KEY, ASSET_RACK_ROOT_KEY, ASSET_REGISTRY_CUSTOM_GROUPS_KEY };
export { ASSET_REGISTRY_DETAIL_COLLAPSED_KEY, ASSET_REGISTRY_DETAIL_WIDTH_KEY, ASSET_REGISTRY_GROUP_COLLAPSE_KEY };
export { ASSET_REGISTRY_RECYCLE_CONFIRM_KEY, ASSET_REGISTRY_RECYCLE_MODE_KEY, ASSET_REGISTRY_RECYCLE_SETUP_KEY };
export { ASSET_REGISTRY_VIEW_SETTINGS_KEY, ASSET_TREE_GROUP_LABELS, ASSET_TREE_STATE_KEY, AVATAR_PLATFORM_LABELS };
export { AVATAR_SUPPORTED_PLATFORMS, AssetRegistryDefaultEntityTypes, CLIENT_JXL_SUPPORT_STORAGE_KEY };
export { CLIENT_SETTING_KEY_UPLOAD_SOURCE, DEFAULT_LOCAL_LIBRARY_NAME, DEFERRED_DOMAIN_JOB_TIMEOUT_MS };
export { DETAIL_COPY_BTN_STYLE, DETAIL_LUT_SAMPLE_HEIGHT, DETAIL_LUT_SAMPLE_WIDTH, DETAIL_MEDIA_CANVAS_GROUP_COLORS };
export { DETAIL_MEDIA_LUT_VIDEO_WIDTH, GOVERNANCE_SUGGESTION_GROUPS, GOVERNANCE_SUGGESTION_KIND_LABELS };
export { INBOX_KIND_LABELS, INBOX_SOURCE_LABELS, JXL_SUPPORT_PROBE_URI, LOCAL_ASSET_PAGE_SIZE };
export { LOCAL_CAPTION_SETTINGS_KEY, LUT_THUMB_CONCURRENCY, LUT_THUMB_SAMPLE_HEIGHT, LUT_THUMB_SAMPLE_WIDTH };
export { MIGRATION_AUTH_CODES, MIGRATION_CANCELLED_CODES, MIGRATION_PATH_CODES, MIGRATION_STATUS_CODES };
export { PROJECT_DIRECTORY_TEMPLATE_TYPES, PROMPT_SOURCE_SETTINGS_KEY, REGISTRY_CACHE_MAX_SIZE };
export { REGISTRY_CACHE_REVISION_FIELD, REGISTRY_CARD_META_CATEGORY_LABELS, REGISTRY_CARD_META_TAGS_STORAGE_KEY };
export { REGISTRY_CARD_SIZE, REGISTRY_FILE_TYPE_LABELS, REGISTRY_INDEX_CHECKPOINT_SYNC_MS };
export { REGISTRY_INDEX_POLL_HIDDEN_MS, REGISTRY_INDEX_POLL_IDLE_VISIBLE_MS, REGISTRY_INDEX_POLL_VISIBLE_MS };
export { REGISTRY_MASONRY_SPAN_CACHE_LIMIT, REGISTRY_OVERVIEW_STAT_GAP, REGISTRY_OVERVIEW_STAT_GAP_COUNT };
export { REGISTRY_PAGE_SIZE, REGISTRY_PREVIEW_CONCURRENCY, REGISTRY_PREVIEW_IMAGE_CACHE_LIMIT };
export { REGISTRY_PREVIEW_PLACEHOLDER, REGISTRY_PREVIEW_ROOT_MARGIN, REGISTRY_PREVIEW_SCROLL_AHEAD_COUNT };
export { REGISTRY_PREVIEW_SCROLL_PRELOAD_INTERVAL_MS, REGISTRY_PREVIEW_TIMEOUT_MS, REGISTRY_ROUTE_PENDING_KEY };
export { REGISTRY_SELECT_OPTIONS, REGISTRY_SESSION_KEY, REGISTRY_SNAPSHOT_KEY, REGISTRY_STATUS_MERGE_BUDGET_MS };
export { REGISTRY_STRUCTURE_QUERY_CHUNK_SIZE, REGISTRY_TAG_RECOMMENDATIONS, REGISTRY_VIRTUAL_GAP };
export { REGISTRY_VIRTUAL_OVERSCAN_ROWS, REGISTRY_VIRTUAL_WINDOW_SIZE, SCRIPT_ASSET_STORAGE_KEY };
export { SIGNAL_FLOW_ACCENT_FALLBACK, SMART_CANVAS_ASSET_INBOX_KEY, STORAGE_KIND_LABELS, SYSTEM_ASSET_BOARDS };
export { SYSTEM_BOARD_RACK_TABS, THUMBNAIL_CACHE_BLOCK_CODES, THUMBNAIL_CACHE_EXCLUSION_HINT };
export { THUMBNAIL_DIRECTORY_FIELD_KEY, VERSION_CONFLICT_MESSAGE, VIDEO_STORYBOARD_IMAGE_STYLE };
export { VIDEO_STORYBOARD_LARGE_STYLE, assetOrganizeUndoStack, configureSourceTagMeta, deferredDomainQueue };
export { detailMediaLutDraw, detailMediaLutListCache, registryLutThumbQueue, sourceTagMeta };
