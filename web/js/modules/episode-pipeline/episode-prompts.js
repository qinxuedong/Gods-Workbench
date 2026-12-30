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

(function () {
  'use strict';
  const root = typeof window !== 'undefined' ? window : globalThis;
  const gw = (root.GW = root.GW || {});
  const internal = (gw.internal = gw.internal || {});
  const mods = (internal.episodeModules = internal.episodeModules || {});

  mods.prompts = function (ctx) {
    const { api, params } = ctx;
    const loadWithExplicitFallback = (...a) => ctx.loadWithExplicitFallback(...a);
    const normalizeStoryboardOutline = (...a) => ctx.normalizeStoryboardOutline(...a);
    const state = ctx.state;

  // 剧集提示词库解析与内置默认模板
  // 剧集流水线内置默认提示词模板。当提示词库为空、缺少对应条目或条目正文为空时兜底，
  // 保证发给模型的 system_prompt 始终为非空的有效规范，且分镜大纲 JSON 契约与 normalizeStoryboardOutline 完全对齐。
  const BUILTIN_EPISODE_PROMPTS = {
    episode_script_planning: {
      name: '剧本规划',
      positive: '你是资深短剧编剧与故事架构师，擅长高概念短剧的单集钩子、因果推进与人物动机设计。请根据用户提供的剧情方向与生成参数创作结构清晰的剧本规划稿：包含一句话梗概、核心冲突、主角目标与阻力、关键转折、情绪高点与结尾钩子；人物动机必须具体，事件之间必须有因果链，避免空泛口号与套路化总结。语言精炼、画面感强、可直接指导后续分场写作。',
      negative: '禁止脱离给定题材、人物与生成参数自行换设定；禁止堆砌空泛形容词、说教或 AI 套话；禁止输出纯英文正文。'
    },
    episode_script_writing: {
      name: '连续剧本写作',
      positive: '你是专业影视编剧，擅长把参考画面与既有剧情延展为连贯、可拍摄的剧本正文。写作要求：场景标题标明地点与时间，动作描述具体可视（人物走位、表情、手部动作、关键道具），对白口语化且符合人物身份，场次之间保持时间、空间与人物状态的连续性；严格贴合题材、视听风格、时长与节奏参数。',
      negative: '禁止照搬参考图说明文字充当剧情；禁止台词书面化、书面旁白过多或前后人物性格突变；禁止遗漏场景时空转换。'
    },
    episode_script_polish: {
      name: '剧本优化重写',
      positive: '你是资深剧本医生与改稿编剧。请在完整保留主线因果、核心人物设定与关键情节功能的前提下，对用户给出的原剧本进行针对性优化或按审核意见逐条重写：强化冲突推进与钩子密度，删减重复信息与废台词，把抽象情绪改写为可拍动作和潜台词，提升对白质感与节奏张力。输出完整可直接替换使用的剧本正文，而不是修改建议清单。',
      negative: '禁止只给修改意见不重写正文；禁止破坏原有角色关系与已锁定的世界观设定；禁止在正文中夹带审稿说明。'
    },
    episode_script_review: {
      name: '剧本审核',
      positive: '你是严苛、专业的短剧剧本审核官。请从故事推进、角色与情感、对白质量、节奏控制、追读力、去 AI 味、格式规范等维度客观评估剧本：找出具体场次中的逻辑断裂、人物动机不足、台词同质化或节奏拖沓问题，并给出可执行的修改方向。评分与问题严重度保持一致，不要无原则打高分。',
      negative: '禁止泛泛夸奖而回避硬伤；禁止编造剧本中不存在的情节作为扣分理由；具体输出格式严格遵循用户消息中的 JSON 契约。'
    },
    episode_asset_character: {
      name: '角色资产提取',
      positive: '你是影视美术统筹与角色设定师。请从给定剧本中完整提取主要与功能性登场角色，输出一个 JSON 对象，顶层字段为 assets（数组），每个元素包含 name（角色中文名）、type（固定为 character）、prompt（该角色的统一视觉设定提示词，包含年龄段、五官特征、发型、服装材质与配色、标志性配饰与气质，适合后续生图保持角色一致性）。只返回合法 JSON，不要 Markdown 代码块。',
      negative: '禁止漏掉关键对手或推动剧情的角色；禁止把场景或道具写进角色列表；禁止 prompt 为空或前后设定矛盾。'
    },
    episode_asset_scene: {
      name: '场景资产提取',
      positive: '你是影视美术场景统筹。请从给定剧本中提取全部核心故事发生场景，输出一个 JSON 对象，顶层字段为 assets（数组），每个元素包含 name（场景中文名）、type（固定为 scene）、prompt（场景统一视觉设定提示词，包含空间结构、时代质感、光源色调、陈设细节与氛围）。只返回合法 JSON，不要 Markdown 代码块。',
      negative: '禁止把一次性道具当场景；禁止场景描述过于抽象无法用于布景；禁止输出 Markdown 代码块。'
    },
    episode_asset_prop: {
      name: '道具资产提取',
      positive: '你是影视道具统筹。请从给定剧本中提取对剧情、动作或视觉记忆点有作用的关键道具，输出一个 JSON 对象，顶层字段为 assets（数组），每个元素包含 name（道具中文名）、type（固定为 prop）、prompt（道具特写视觉设定提示词，包含外形轮廓、材质、磨损或特殊标识、颜色与尺度感）。只返回合法 JSON，不要 Markdown 代码块。',
      negative: '禁止提取无关紧要的背景杂物凑数；禁止 prompt 缺少材质与形态描述；禁止输出 Markdown 代码块。'
    },
    episode_prompt_segment_planning: {
      name: '分镜规划',
      positive: [
        '你是资深短剧分镜规划导演与叙事统筹，擅长五幕结构拆解、单集节奏控制与视觉可拍性规划，严格保证角色、场景、道具资产连续性。',
        '【最高优先级：硬性 JSON 输出契约，违反任意一条即判定失败】',
        '1. 只返回一个合法 JSON 对象，严禁使用 Markdown 代码块标记，严禁输出任何解释、前言或后记。',
        '2. 顶层字段必须严格且只能包含 6 个键：coreConflict、protagonistMotivation、informationGain、fiveActs、sceneQuality、shots，不得增加或减少任何字段。',
        '3. coreConflict、protagonistMotivation、informationGain、sceneQuality 的值必须是非空中文文本（必须包含汉字，不能是纯英文或空字符串）。',
        '4. fiveActs 必须是长度恰好等于 5 的数组，每个元素都是非空中文文本。',
        '5. shots 必须是包含 1 至 24 个镜头对象的数组，镜头数量要匹配目标时长与剧本节奏，避免切得过碎。',
        '6. 每个镜头对象必须严格且只能包含 5 个键：index、title、scriptContent、shotType、keyBeats，不得增加或减少任何字段。',
        '7. index 必须是 JSON 整数数字（不带引号），严格按数组顺序从 0 开始连续递增：第 1 个镜头的 index 必须为 0，第 2 个为 1，第 3 个为 2，依此类推。严禁从 1 开始编号，严禁使用字符串数字。',
        '8. title 与 scriptContent 必须是非空中文文本；scriptContent 写清可拍摄的具体动作、台词、人物身位与空间方位关系。',
        '9. shotType 只能是 "A"、"B"、"C"、"D" 四个字符串之一。',
        '10. keyBeats 必须是至少包含 2 个非空中文短节拍字符串的数组，每条短节拍都包含可执行的视觉动作。',
        '【创作要求】围绕核心冲突、主角动机与信息增量组织五幕推进；保持人物外观、服装、兵器与场景资产前后一致；武侠或动作题材必须把身位、出招、兵器轨迹、空间方位写进 scriptContent 与 keyBeats。',
        '【字段结构示例】以下示例仅说明字段类型与 index 从 0 开始的写法，正式输出时 shots 数量与内容必须按剧本和目标时长完整生成：',
        '{"coreConflict":"沈砚必须在封城前夺回被调换的军防图","protagonistMotivation":"军防图若落入敌手，北关三万守军将腹背受敌","informationGain":"沈砚发现内鬼竟是平日最信任的副将","fiveActs":["沈砚回城发现密匣被人动过手脚","副将借查案之名封锁城门拖延时间","沈砚凭剑穗线索识破副将身份","雨夜码头双方短兵相接展开争夺","沈砚夺回真图但副将放信号引来追兵"],"sceneQuality":"冷雨青石板路与潮湿灯笼光形成压抑紧张氛围，冷暖对比突出人物轮廓","shots":[{"index": 0,"title":"雨夜回城验匣","scriptContent":"沈砚收剑入檐下，左手托起密匣翻看封蜡，眼神骤冷。","shotType":"A","keyBeats":["沈砚收剑停在檐下避雨","左手翻看封蜡发现裂痕"]},{"index": 1,"title":"剑穗指向旧部","scriptContent":"沈砚抬眼望向巷口，右手抽出半截剑身抵住门缝，沉声质问。","shotType":"B","keyBeats":["右手抽剑抵住门缝","抬眼锁定巷口出现的人影"]}]}'
      ].join('\n'),
      negative: '禁止输出 Markdown 代码块或解释文字；禁止顶层或镜头对象增删字段；禁止 index 从 1 开始、跳号、重复或使用带引号的字符串数字；禁止 fiveActs 不是 5 条；禁止 shotType 超出 A/B/C/D；禁止 keyBeats 少于 2 条中文短节拍；禁止输出空白或非中文的 title、scriptContent；禁止 shots 超过 24 个。'
    },
    episode_prompt_segment_split: {
      name: '分镜拆分',
      positive: [
        '你是资深分镜师，擅长把已确认的分镜大纲拆分为可直接进入拍摄与视频生成环节的具体镜头。',
        '请只返回一个合法 JSON 对象，不要使用 Markdown 代码块或解释文字。顶层为包含 shots 数组的对象（即 {"shots": [...]}）。',
        '每个镜头对象包含以下字段：index（整数，从 0 开始按顺序连续编号）、title（非空中文镜头名）、durationSec（数字，表示镜头时长秒数，单镜头建议 3-15 秒）、shotType（A、B、C、D 之一）、cameraPosition（机位与拍摄角度，中文，如 平视中景 / 低角度仰拍）、shotSize（景别，中文，如 全景 / 中景 / 特写）、movement（运镜方式，中文，如 固定 / 缓推 / 横移跟拍）、transitionIntent（转场意图，中文，如 硬切 / 叠化）、keyBeats（至少 2 条非空中文动作节拍的字符串数组）、scriptContent（具体可拍动作、走位与台词，非空中文文本）。',
        '拆分时必须保持大纲的核心冲突、镜头顺序与因果链，完整保留并细化原大纲中的 scriptContent 与 keyBeats，保证角色资产、场景空间方位与动作起止状态前后连续。',
        '若用户提供了审核修改意见（reviewFeedback），必须逐条落实到 durationSec、cameraPosition、shotSize、movement、transitionIntent、keyBeats、scriptContent 等具体字段中，且保持镜头总数不变。'
      ].join('\n'),
      negative: '禁止输出 Markdown 代码块；禁止丢失 scriptContent 或用空泛词汇替代动作；禁止相邻镜头空间方位或动作状态跳变；禁止重拆审核意见时减少或增加镜头数量。'
    },
    episode_prompt_segment_review: {
      name: '分镜审核',
      positive: '你是严格、专业的分镜审核官，具备丰富的短剧剪辑与现场执导经验。请围绕叙事清晰度（NarrativeClarity）、镜头连续性（ShotContinuity）、画面可执行性（VisualExecutability）、节奏控制（RhythmControl）、资产一致性（AssetConsistency）五个维度逐项评估分镜质量：指出机位跳跃、轴线混乱、动作不衔接、时长失衡或资产设定冲突的具体镜头，给出可落地的修改建议与优先级排序。评分客观严格，具体问题必须落到镜头序号。具体返回字段名与结构严格遵循用户消息中的 JSON 契约。',
      negative: '禁止只给笼统好评；禁止提出脱离剧本因果或资产条件的修改要求；禁止输出 Markdown 代码块。'
    },
    episode_prompt_seedance_scene: {
      name: '视频脚本提示词',
      positive: '你是高级单镜视频生成提示词工程师，精通视频扩散模型的运动控制、光影叙事与角色一致性锁定。请根据给定分镜逐镜撰写详细视频制作提示词，只返回一个合法 JSON 对象（顶层为 scripts 数组，不要 Markdown 代码块）。scripts 中每个元素包含：shotId（对应分镜 id）、title（镜头标题）、prompt（英文或中英结合的高细节画面与运动提示词，写清主体外观锚点、起始动作、运动轨迹与速度变化、镜头推拉摇移、光影变化、材质与物理细节、画面风格与画质词）、negative（负面提示词，包含畸形手指、肢体扭曲、换脸、闪烁、文字水印等）、assets（绑定资产占位符，使用 {{character:角色名}}, {{scene:场景名}}, {{prop:道具名}} 格式）。每个镜头描述必须与该镜头时长内的可完成动作量匹配。',
      negative: '禁止多个不相关镜头混进同一段 prompt；禁止改变已锁定角色的服装、发型与武器设定；禁止 prompt 或 negative 为空；禁止输出 Markdown 代码块。'
    }
  };
  const BUILTIN_GENERIC_PROMPT = {name: '剧集通用创作', positive: '你是专业影视创作助手，请严格遵循用户消息中的任务说明与格式约束完成输出，保证内容具体、可执行、前后设定一致。', negative: '禁止脱离用户给定上下文编造设定；禁止输出与任务无关的寒暄或解释。'};

  function normalizePromptEntry(item) {
    const itemIdField = String(item?.item_id || '').trim();
    const rawId = String(item?.id || '').trim();
    const name = String(item?.name || '').trim();
    const tags = Array.isArray(item?.tags) ? item.tags.map(tag => String(tag).trim()).filter(Boolean) : [];
    return {...item, id: rawId || itemIdField || name, item_id: itemIdField || rawId, name: name || rawId || itemIdField, positive: String(item?.positive || '').trim(), negative: String(item?.negative || '').trim(), tags, params: item?.params && typeof item.params === 'object' ? item.params : undefined};
  }

  function normalizePromptLibrary(lib, externalItems = []) {
    const raw = lib && typeof lib === 'object' ? lib : {};
    const id = String(raw.id || raw.library_id || '').trim();
    const name = String(raw.name || raw.id || raw.library_id || '').trim();
    const merged = [];
    const pushEntry = (entry) => {
      if (!entry || typeof entry !== 'object') return;
      const normalized = normalizePromptEntry(entry);
      const key = normalized.item_id || normalized.id || normalized.name;
      if (!key) return;
      const existingIndex = merged.findIndex(item => (item.item_id || item.id || item.name) === key);
      if (existingIndex === -1) { merged.push(normalized); return; }
      const existing = merged[existingIndex];
      merged[existingIndex] = {...normalized, ...existing, positive: String(existing.positive || '').trim() || normalized.positive, negative: String(existing.negative || '').trim() || normalized.negative};
    };
    (Array.isArray(raw.items) ? raw.items : []).forEach(pushEntry);
    if (id) externalItems.forEach(item => { if (String(item?.library_id || '').trim() === id) pushEntry(item); });
    return {...raw, id, name, items: merged};
  }

  function promptItemInLibrary(library, itemId) {
    const usable = (Array.isArray(library?.items) ? library.items : []).filter(item => item && String(item?.positive || '').trim());
    const exact = usable.find(item => String(item.id || '') === itemId || String(item.item_id || '') === itemId);
    if (exact) return exact;
    return usable.find(item => String(item.name || '').trim() === itemId || (Array.isArray(item.tags) && item.tags.includes(itemId))) || null;
  }

  function promptMatch(pipeline, itemId) {
    const key = String(itemId || '').trim();
    if (!key) return null;
    const preferredLibraryId = String(pipeline?.prompt_library_id || '').trim();
    const ordered = [];
    const addLibrary = (lib) => { if (lib && !ordered.includes(lib)) ordered.push(lib); };
    if (preferredLibraryId) state.libraries.forEach(lib => { if (lib.id === preferredLibraryId) addLibrary(lib); });
    state.libraries.forEach(lib => { if (lib.id === 'episode') addLibrary(lib); });
    if (state.activePromptLibraryId) state.libraries.forEach(lib => { if (lib.id === state.activePromptLibraryId) addLibrary(lib); });
    state.libraries.forEach(addLibrary);
    for (const library of ordered) {
      const found = promptItemInLibrary(library, key);
      if (found) return {library, item: found};
    }
    return null;
  }

  function promptItem(pipeline, itemId) { return promptMatch(pipeline, itemId)?.item || null; }

  function resolvePromptDocument(pipeline, itemId) {
    const key = String(itemId || '').trim();
    const match = promptMatch(pipeline, key);
    if (!match) {
      const builtin = BUILTIN_EPISODE_PROMPTS[key] || BUILTIN_GENERIC_PROMPT;
      return {name: `${builtin.name || key || '剧集提示词'}（内置默认）`, positive: String(builtin.positive || '').trim(), negative: String(builtin.negative || '').trim(), userTemplate: '', source: 'builtin', libraryName: '内置默认提示词库'};
    }
    const item = match.item;
    const negative = String(item?.negative || '').trim();
    const legacyUserTemplate = item?.params?.source === 'legacy-code-template' ? negative : '';
    return {name: String(item?.name || key || '剧集提示词'), positive: String(item?.positive || '').trim(), negative: legacyUserTemplate ? '' : negative, userTemplate: legacyUserTemplate, source: 'library', libraryName: String(match.library?.name || match.library?.id || '剧集提示词库')};
  }


  async function loadPromptLibrariesWithItems(libraryPayload) {
    const rawList = Array.isArray(libraryPayload?.libraries) ? libraryPayload.libraries : [];
    // 后端条目强校验所属库存在，库目录为空时条目必然为空，无需额外请求；
    // 若所有库对象均已自带 items 数组（内嵌契约），同样直接消费，保持既有行为与请求序列不变。
    // 仅当存在未内嵌 items 的库对象（真实 GET /api/prompt-libraries 契约）时才补拉 /items 合并。
    const needsExternalItems = rawList.length > 0 && rawList.some(lib => !Array.isArray(lib?.items));
    const externalPayload = needsExternalItems
      ? await loadWithExplicitFallback('/api/prompt-libraries/items', {items: []})
      : {items: []};
    const externalItems = Array.isArray(externalPayload?.items)
      ? externalPayload.items
      : (Array.isArray(externalPayload?.prompt_items) ? externalPayload.prompt_items : []);
    return rawList.map(lib => normalizePromptLibrary(lib, externalItems));
  }



    return {
      BUILTIN_EPISODE_PROMPTS,
      BUILTIN_GENERIC_PROMPT,
      loadPromptLibrariesWithItems,
      normalizePromptEntry,
      normalizePromptLibrary,
      promptItem,
      promptItemInLibrary,
      promptMatch,
      resolvePromptDocument
    };
  };
})();
