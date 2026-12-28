# Gods-Workbench 设计系统指南

- **状态**：CURRENT
- **适用范围**：`web/` 原生 HTML、JavaScript、CSS 及其可复用组件
- **权威顺序**：`AGENTS.md` 的工程与洁净室约束 > 用户2026-10-12按钮范围与状态裁决及 `.local/docs/design/按钮设计标准/{DESIGN.md,code.html,screen.png}` 的按钮视觉真源 > 本指南与项目实现 > 页面局部样式
- **目的**：保留对未来项目仍有效的视觉、交互和无障碍规则；不复制历史设计稿、截图、提示词或旧页面叙述。

## 1. 设计原则

1. **硬件化但不伪造业务状态**：黑金硬件质感用于层级、焦点和操作反馈；颜色、灯效、仪表和动画不能代替后端真实状态。
2. **原生优先**：页面使用原生 HTML5、现代 JavaScript 和 CSS；不引入 React、Vue、Webpack、Vite 或新的构建链。
3. **分层真源**：项目全局 token、字阶、间距和交互规则在本指南与实现中维护；按钮视觉以指定本地原稿为真源，页面专项文档不得另建全局 token。
4. **可验证**：每个视觉状态必须能由文字、图标或可访问名称复述；设计说明不能替代契约测试、浏览器验证或生产验收。

## 2. 视觉 token


### 资产类型色

类型色统一定义在 `web/css/base/hardware-tokens.css`；金色仅用于系统强调，不作为任何资产类型的颜色。

| 类型 | 变量 | 色值 |
|---|---|---|
| image | `--asset-type-image` | `#20a35a` |
| video | `--asset-type-video` | `#2878d0` |
| audio | `--asset-type-audio` | `#24a38a` |
| font | `--asset-type-font` | `#f5d7b0` |
| model | `--asset-type-model` | `#ff6b6b` |
| text | `--asset-type-text` | `#bd8bf0` |
| document | `--asset-type-document` | `#80c2c2` |
| workflow | `--asset-type-workflow` | `#9381bb` |
| project_file | `--asset-type-project_file` | `#c98675` |
| other | `--asset-type-other` | `#98bfff` |

**使用场景**：卡片顶部色条、统计项小色块、单色类型图标、选中态描边与淡底取色。

**禁用场景**：正文文字、数量数字、大面积背景填充；任何类型色都不得与系统金色混用。

**资产统计条例外**：资产库顶部概览统计条中，「资产总量」是系统汇总而非资产类型，其图标、加载条与选中态一律使用系统金色 `--vault-gold`；其余统计项的加载条取自身类型色，数字保持纯白、名称与占比保持中性灰。

**选色要求**：类型色两两之间需在 Lab 空间保持足够色差，并同时满足深色与浅色主题下的可辨识度。

**已知紧凑配对**（按当前色值实测 Lab 色差，产品明确指定的取值，调整前须一并复核）：

- font `#f5d7b0` ↔ 系统金 `#dfc384` 为 14.8，是全表最接近的一对；两者仅靠「色条/图标 vs 数字与选中态」的位置区分，字体色不得用于任何文字。
- font 与白底对比度为 1.38，浅色主题下图标与色条偏淡，靠卡片边框与固定栏位辨识；若要提升辨识度需改深字体色或调整系统金色。
- document `#80c2c2` ↔ audio `#24a38a` 为 25.3，other `#98bfff` ↔ workflow `#9381bb` 为 26.3，靠明度与色相偏差区分。

### 2.1 表面与品牌

| Token | 值 | 用途 |
| :--- | :--- | :--- |
| `surface` | `#090a0d` | 页面主表面 |
| `surface-deep` | `#040507` | 凹槽、输入区和低层面板 |
| `surface-raised` | `#141720` | 卡片、弹窗和高层面板 |
| `primary` | `#dfc384` | 主品牌香槟金、焦点和主要动作 |
| `primary-soft` | `#fae2c8` | 高亮文本和主色容器 |
| `secondary` | `#eddab3` | 次级强调 |
| `compute` | `#38bdf8` | 算力、进行中或当前项 |

### 2.2 语义色

- `emerald`：在线、完成、已确认；
- `cyan`：当前、计算、信息；
- `amber`：排队、注意、待处理；
- `rose`：失败、拒绝、高负荷；
- `slate`：次要、归档、不可用。

语义色必须同时配合文字、图标或状态标签，不得只用颜色传递信息。

## 3. 字体、字阶与布局

- 字体仅使用 `web/vendor/fonts/SourceHanSansCN-{Bold,Medium,Normal}.otf` 与系统原生回退栈；不得新增字体或运行时外链字体 CDN。
- 页面级字阶固定为：主标题 `16px/24px/700`、栏目/卡片标题 `14px/22px/500`、正文与输入 `14px/22px`、元数据/辅助文字 `12px/18px/400`。2026-10-11 用户确认保留既有标题字阶；按钮文字采用 BUTTON-SYSTEM-SPEC.md 的尺寸矩阵，不再继承正文控件字号。
- 标题和正文保持足够对比度与可读行高；不要用微小文字承载关键操作或错误说明。
- 标准外边距 `24px`，区块间距 `32px`，可扫描列表行高 `56px`；移动端允许缩小外边距，但不得破坏触控目标和阅读顺序。
- 倒角、金属渐变、局部阴影和 UV 表只表达控件层级，不表达权限、任务完成或数据可信度。

## 4. 组件与交互

- **按键与控制组件（Buttons）**：遵循 [BUTTON-SYSTEM-SPEC.md](BUTTON-SYSTEM-SPEC.md) 的项目实现映射，并以指定本地原稿 `.local/docs/design/按钮设计标准/{DESIGN.md,code.html,screen.png}` 为视觉依据；具体按钮以 `code.html` 的最终计算样式为准，其中最后加载的样式表 `custom-refined-overrides` 覆盖前面的演示 CSS；内联 `style` 与 `!important` 仍按 CSS 优先级核对。八类分别为 Pill、Tactile、Round Push、Segmented、Rocker、Slide Toggle、Launch Orb、Dial；原稿的第08节是实现速查，不是按键族系。保留原稿材质差异和深工控暗绯红（`#8C0000`）危险态，不把示例场景转成业务授权。已确认页面标题16/14px、既有AI微球32px；Dial目前没有产品消费者，不因进入设计字典而增加功能。字体、无障碍、减少动效和禁用状态仍服从仓库工程约束。
- **按钮使用与状态**：2026-10-12用户纠正要求拟物发光胶囊仅固定顶栏10个导航使用，其他位置使用常规按钮及真实选择态。金色主按钮默认、悬浮、按压均保持金色背景和深色刻字；悬浮上移2px并提亮，按压下移2.5px、缩放0.97并形成内凹阴影，不能被常规黑色按压态覆盖。
- **顶栏**：保持稳定高度和明确的页面标题、身份入口、状态入口；身份状态来自真实认证状态。
- **微球尺寸例外**：原稿有 `48px` 大样例；输入框行内示例的实际 HTML 是 `w-8 h-8`，即 `32px`，其“30px”注释不作为尺寸依据。2026-10-11 用户确认全站既有 AI 微球入口保留 `32px`；材质、状态、焦点与动效降级仍按新按钮规范验收。规范族系是设计字典，不授权新增未实现的业务动作。
- **面板/卡片**：使用清晰的标题、边界和层级；不要用装饰遮挡正文或操作。
- **表单**：每个输入有可见标签、键盘顺序、错误说明和提交中的禁用状态；错误信息使用标准接口错误包转换后的用户可读文本。
- **弹窗**：打开后焦点可达，关闭方式明确，不能把关键流程藏在不可访问的悬浮层中。
- **导航**：保留浏览器后退、深链上下文和显式失败状态；不得用空白 200 页面或无限重定向掩盖能力缺失。
- **状态反馈**：支持 `prefers-reduced-motion`；动画只强化状态，不是状态本身。

### 4.1 下拉菜单统一标准（`GW-UI-SEL-01`，强制）

> **视觉真源**：素材库顶栏「分组」自绘列表（`.registry-toolbar-select .registry-select-menu`，2026-12-23 相国指定截图为准）。
> **实现载体**：`web/css/components/gw-native-select.css` 与 `web/js/core/gw-native-select.js`（`window.GWNativeSelect`）。
> **适用强制级别**：全站所有产品页面、内嵌页（`web/embeds/`）与弹窗/抽屉内的单选下拉菜单，后续新增或改造下拉**一律按本标准执行**，禁止回退到系统原生弹层或另起私有旧主题下拉。既有 `registry-select-menu`（分组/排序/项目胶囊）与本标准同源同风格，保持不回退。

1. **唯一结构与共享入口**：
   - 所有单选下拉统一通过 `GWNativeSelect` 增强；业务代码优先提供原生 `<select>` 承载 `value`/`name`/`change`/`input` 与表单语义，由公共组件自动生成 `.gw-select-trigger`（`role="combobox"`、`aria-haspopup="listbox"`、`aria-expanded`、`aria-controls`）与自绘弹层 `.gw-select-menu`（`role="listbox"`，选项为 `role="option"` 的 `<button type="button">`）。
   - 组件通过 `enhanceAll` 与 `MutationObserver` 自动覆盖页面静态与运行时动态插入的全部 `<select>`（含各页面与 `web/embeds/`）；宿主 HTML 必须引入 `/static/css/components/gw-native-select.css` 与 `/static/js/core/gw-native-select.js`（主页面 `<script>` 置于 `body` 直接子级，兼容 `workbench-shell.js` 路由切换）。确需豁免极少数技术控件时显式声明 `data-gw-no-enhance`，不得自行改回裸原生弹层。
   - 原生 `<select>` 保留在 DOM 中作透明底层（`opacity: 0`、`pointer-events: none`、`tabindex="-1"`、`aria-hidden="true"`），由自绘触发器覆盖交互；**严禁**让鼠标点击触发系统原生下拉，也**严禁**用 `display: none` 破坏自动化 `select_option()` 与布局读取。
2. **弹层视觉 Token 与形态（对齐图2「分组」菜单）**：
   - 面板：`border-radius: 10px`，`padding: 4px`，`border: 1px solid var(--gw-select-menu-border, rgb(223 195 132 / 0.26))`，深色主题为深灰渐变 `linear-gradient(180deg, rgb(27 31 39), rgb(15 17 22))`（通过 `--gw-select-menu-surface-top` / `--gw-select-menu-surface-bottom` Token 映射），阴影 `0 18px 38px rgb(0 0 0 / 0.62)`；宽度默认不小于触发器、允许随内容加宽但上限 `420px` 且不超出视口，最大高度 `280px` 内部纵向滚动，无右侧三角装饰或系统方框。
   - 选项：圆角 `7px`，`min-height: 30px`，`padding: 6px 10px`，深底字色为中性浅灰（默认 `rgb(198 204 216)`）；**选中态**（`.is-selected` / `aria-selected="true"`）使用香槟金淡底 `rgb(223 195 132 / 0.18)` 与金色文字 `var(--gw-warning)`（加粗），**悬停与键盘高亮态**（`.is-highlighted` / `:hover`）使用淡金底 `rgb(223 195 132 / 0.14)` 与金色文字。
   - 严禁出现 Windows/系统浅蓝选中块、纯白或纯黑直角原生下拉列表、原生方角焦点框。`optgroup` 分组以只读 `.gw-select-group-label` 小字呈现，不可点击、不参与键盘循环；禁用选项与禁用触发器透明度降级且不可选。
   - 浅色主题保留本标准的圆角与金色层级，改为浅底（`var(--card, rgb(255,255,255))`）深字（`var(--text-main, rgb(17,20,26))`）与淡金选中底；`.gw-select-group-label` 在浅色下固定使用深灰 `rgb(55 65 81)`（对白底对比度 > 8:1，满足 WCAG AA 4.5:1），菜单容器默认前景色与箭头 `stroke` 同步切换为浅色深字色。字阶仅使用已登记 Token（如 `var(--gw-type-body-sm)`），样式中颜色使用 Token 或受控 `rgb()` 通道，禁止新增未通过 `var()` 消费的裸 hex。
3. **交互、键盘与无障碍契约**：
   - 非阻塞浮窗遵循 `GW-UI-FW-01`：点击外部关闭且首次点击**不穿透**触发底层按钮；`Escape` 只关闭当前展开的下拉菜单并将焦点返还触发器（绝不连带关闭外层模态弹窗）；窗口失焦或切换其他下拉时自动收起旧菜单；在已登记 `FloatingDismissal` 的模态弹窗内点击下拉菜单项不得误关外层弹窗；脱离 `FloatingDismissal` 的页面由组件内置兜底提供同等关闭能力。
   - 键盘支持 `Tab` 聚焦触发器（香槟金焦点环），`Enter`/`Space`/`ArrowDown`/`ArrowUp` 展开，`ArrowUp`/`ArrowDown` 在可选项间循环移动高亮，`Home`/`End` 首尾跳转，`Enter` 选定并派发原生 `input`/`change`，单字符连续输入快速检索（typeahead）。组件在 `window` capture 阶段统一收口下拉交互按键：typeahead 无论是否匹配到选项（含 Backquote `` ` ``/`·` 物理键 `code === "Backquote"` 输入法态）均执行 `preventDefault` + `stopPropagation`，绝不冒泡至 document/window 业务热键；展开态按 `Tab` 立即关闭菜单并将焦点显式移至下一合法可聚焦元素（外层模态内必须限制在该模态内部，listbox 选项一律 `tabindex="-1"` 不成为 Tab 停靠点）。展开态通过触发器 `aria-activedescendant` 标识高亮项，选项同步 `aria-selected`。
   - 模态弹窗焦点陷阱与全局单键快捷键必须排除透明原生 `<select>`，并将 `[role="combobox"]` 与 `.gw-select-menu` 视为输入态，菜单内按键不得触发画布/列表单字符快捷键。
4. **业务与值同步契约**：点击自绘选项更新底层 `select.value` 并触发原生 `input`/`change`（业务监听一次收到新值）；外部 `page.select_option()`、直接写入 `select.value`（value setter 拦截同步）、异步替换 `innerHTML`/`options` 及修改 `disabled` 均实时同步到触发器文案、选中态与菜单项。已挂载选项的 `registry-select-menu` 胶囊沿用既有语义。
5. **CI 与验收要求**：改动下拉样式或控制器后必须通过 `tests/frontend/qin-631-native-select-pilot.test.mjs`（Token、浅底深字、60 处源码基线与防裸 hex 棘轮）及本标准对应窄测（真实浏览器断言弹层计算样式、无系统蓝高亮、模态内不误关与 `select_option` 兼容）。设计评审与 Code Review 发现新的未包装自绘私有下拉、系统原生蓝底弹层或旧主题硬编码色，一律打回。

### 4.2 文本输入与文档预览统一标准（GW-UI-TXT-01，强制）

> **视觉真源**：素材库文本资产详情预览与正文编辑控制台（`.asset-detail-console-editor-shell` / `.asset-detail-console-textarea` / `.asset-detail-console-document`，`QIN-688` 已验收基线）。
> **实现载体**：`web/css/components/gw-text-surface.css` 与 `web/js/core/gw-text-surface.js`（`window.GWTextSurface`）。
> **适用强制级别**：全站 10 个核心产品页、内嵌页（`web/embeds/episode-pipeline.html`）、弹窗/抽屉内的多行 `<textarea>`、可编辑文档区（`contenteditable`）与长文本/Markdown/JSON/Prompt/Log/结果预览块（`.gw-text-surface` / `[data-gw-text-surface]`），后续新增或改造**一律按本标准执行**，严禁回退到历史冷蓝灰（`#182532` / `#18232d`、`bg-slate-*` 或 `--sf-raised !important`）或暗色硬编码底色。

1. **表面色板与双主题语义 Token（零裸 hex）**：
   - 统一消费语义变量：编辑与文档承载底 `var(--gw-surface-bg)`、外框容器 `var(--gw-surface-panel)`、正文 `var(--gw-text)`、辅助/占位符 `var(--gw-text-muted)`、边框 `1px solid var(--gw-border)`、聚焦态 `border-color: var(--gold-medium)` 与香槟金焦点环 `rgb(226 196 120 / 0.16)`、选区高亮 `rgb(226 196 120 / 0.38)`。
   - **深色主题（`dark`）**保持中性纯灰黑金控制台层次；**浅色主题（`light`）**沿用 `GW-UI-THM-01` 暖白/浅拉丝铝纸面底色与深字色（正文与占位符对比度 WCAG AA ≥ 4.5:1），聚焦环自动切换古铜金 `rgb(117 85 28 / 0.22)`。
   - `hardware-design-system.css` 与 `episode-pipeline.css` 中的表单文本控件直连 `var(--gw-surface-bg)` / `var(--gw-text)` / `var(--gw-border)`，禁止再通过 `--sf-raised !important` 强盖为冷蓝灰，也不得在 `textarea` 上锁死 `font-size: ... !important`。
2. **Shift + 滚轮字体缩放契约（`--gw-text-zoom`）**：
   - 仅通过元素级 CSS 自定义属性 `--gw-text-zoom`（默认 `1`，合法范围 `0.75`–`2.00`，步进 `0.05`，即 `75%`–`200%`）联动 `calc(var(--gw-text-base-size, var(--gw-type-body)) * var(--gw-text-zoom, 1))` 与行高 `calc(var(--gw-text-base-lh, 1.72) * 1em)`；**严禁**裸写 `element.style.fontSize`，以防破坏字阶规范与 `zoom` 禁令。
   - 缩放倍率自动持久化到 `localStorage`（按显式 `data-gw-zoom-key` 或页面级兜底键保存），在隐私模式或存储受限抛错时静默降级到内存映射，不抛未捕获异常；缩放时于目标右上角展示瞬态百分比胶囊，支持双击或点击胶囊按钮一键重置 `100%`；`prefers-reduced-motion` 下关闭过渡动画。
   - 素材库正文控制台（`asset-manager/preview.js`）复用 `GWTextSurface.readStoredZoom` / `writeStoredZoom` 同步 `Shift+滚轮` 缩放持久化，保持工具栏 `- / % / +` 与滚轮状态一致。
3. **作用域隔离与避让边界（防双触发）**：
   - 仅当指针位于合法文本输入或文档预览区内部且按下 `Shift` 键（排除 `Ctrl` / `Meta` 浏览器整页缩放）时响应缩放；命中后在 `capture` 阶段同时调用 `event.preventDefault()` 与 `event.stopPropagation()`，防止分镜画布（`storyboard.html`）卡片内 `<textarea>` 缩放时同时触发外层画布缩放。
   - 显式避让已有专属文字缩放控制器的容器（`[data-detail-text-stage]`、`.asset-detail-console-editor-shell`、`[data-gw-text-zoom-owner="custom"]`、`[data-gw-text-zoom="off"]`），杜绝资产库正文控制台一次滚轮双步进。
   - 不抢占资产库网格卡片缩放（`[data-registry-zoom-area]`）、底部概览条、纯图片/视频媒体视口，以及未按 `Shift` 时的正常纵向滚动与已有横向滚动容器。
4. **宿主挂载与 CI 门禁**：
   - 所有产品页与 `web/embeds/episode-pipeline.html` 引入 `/static/css/components/gw-text-surface.css` 与 `/static/js/core/gw-text-surface.js`，`workbench-shell.js` 在初始化与路由切换时自动执行 `GWTextSurface.enhanceAll(document)`，组件内置 `MutationObserver` 自动覆盖动态注入的多行文本框与文档预览块。
   - 改动文本表面样式或缩放控制器后，必须通过 `tests/frontend/qin-779-text-surface-standard.test.mjs`、`tests/frontend/qin-492-workspace-pages-theme.test.mjs`、`tests/frontend/qin-772-full-light-theme-coverage.test.mjs` 及真实浏览器双主题、四宽与 `Shift+滚轮` 持久化验证。

## 5. 无障碍与响应式门禁

- 所有可操作元素可用键盘访问，并有可见焦点；图标按钮必须有 `aria-label` 或等效可访问名称。
- 颜色对比、错误提示、成功提示和禁用状态不能只依赖颜色或动效。
- 支持窄屏单列、文字放大、强制颜色模式和减少动态效果；布局不能依赖全局 `zoom`。
- 真实浏览器验证至少覆盖键盘路径、弹窗焦点、表单错误和窄屏关键入口。

## 6. 资源与验证

- 不提交图片、截图、音视频、压缩包或未授权字体；本地字体只允许 AGENTS 白名单三件套。
- 不新增外部 CDN、远程图片或未审第三方组件；图标和样式使用仓库已准入的本地资源。
- 修改全局 token、字体、布局或交互时，同步更新契约/浏览器测试和回滚说明。
- 设计通过不等于业务验收通过；必须把代码、定向测试、浏览器实测、远程 CI 和生产验收分开记录。

## 7. 明确不属于本指南

旧页面壳、历史 V2 施工记录、截图索引、设计工具提示词、旧字体/外链依赖、旧仓实现和任何未审第三方材料均不构成新仓设计规则。

## 8. 全站亮色主题设计标准（GW-UI-THM-01）

> **规范编号**：`GW-UI-THM-01`（QIN-772 / Issue #1091 起强制）
> **权威实现载体**：`web/css/base/hardware-tokens.css`、`web/css/base/hardware-design-system.css`、`web/css/base/hardware-buttons.css`、`web/css/base/side-bus-unified.css`、`web/css/components/omnibar.css` 及页面样式中的 `html[data-theme="light"]` 作用域规则（统一标记 `QIN-772 GW-UI-THM-01`）。
> **适用强制级别**：全站所有主页面（`web/pages/`）、独立分享页（`web/asset-share.html`）、内嵌页（`web/embeds/`）与全部浮窗、菜单、Toast 和动态注入组件，后续新增或改造样式一律按本标准执行。

### 8.1 视觉定位与表面层级

1. **视觉基调**：暖白 / 浅拉丝铝工业硬件（与黑金同源、非简单反色）。保留克制的 1px 金属细边、清晰键槽内凹感与微倒角（4~8px），去掉暗色重投影与霓虹发光，禁止刺眼荧光金与塑料纯白。
2. **表面层级（由大到小、由底盘到浮层）**：页面主底板略暖灰，面板略亮，卡片近雾白，输入凹槽刻意略深于卡片以形成真实内凹键槽层次，纯白保留给浮层：

| 层级 | 主 Token（含兼容旧别名） | 亮色取值 | 用途 |
|---|---|---|---|
| 底板 | `--chassis-bg` / `--gw-surface-bg` / `--bg` / `--bg-base` / `--page` | `rgb(234, 232, 226)` | 页面主底板、壳层背景 |
| 面板 | `--panel-dark` / `--gw-surface-panel` / `--panel` / `--panel-raised` / `--sidebar-bg` | `rgb(243, 242, 238)` | 顶栏浅铝面、侧栏总线、次级面板 |
| 卡片 | `--card-start` / `--gw-surface-card` / `--card` / `--card-solid` | `rgb(252, 251, 248)` | 主卡片、表格主体、审阅/配置卡 |
| 卡片末端 | `--card-end` / `--gw-surface-card-end` | `rgb(246, 245, 241)` | 卡片微渐变收尾（极浅、无发光） |
| 输入凹槽 | `--gw-control-bg` / `--soft-2` / `--gw-inset-surface` | `rgb(229, 227, 220)` | 输入框底、recessed deck、键槽凹槽 |
| 浮层 | `--gw-surface-overlay`（纯白） | `rgb(255, 255, 255)` | 模态对话框、抽屉、Popover、Omnibar 面板、右键菜单、自绘下拉菜单 |

3. **桥接与旧名变量**：`--card` 在亮色下对齐 `rgb(252, 251, 248)`（组件若需纯白浮层显式用 `var(--gw-surface-overlay)`），`--text-main` 对齐主文字色，`--gold-deep` 对齐浅金棕淡底 `rgb(241, 232, 210)`；侧栏与 legacy SIGNAL-FLOW 页面（如 `body.gw-signal.gw-legacy-signal`）的 `--sf-*` 变量必须由 `html[data-theme="light"]` 下的高特异度规则显式给定，禁止浅色页面继承到暗色 `--sf-*` 暗底。

### 8.2 色板与对比度红线（WCAG AA ≥ 4.5:1）

所有取值基于 WCAG 2.1 相对亮度公式实测，并需通过真实 Chromium `getComputedStyle` 合成背景复核：

| 语义 | Token | 亮色值 | 对比度与红线说明 |
|---|---|---|---|
| 主文字 | `--gw-text` / `--text` / `--text-main` / `--strong-text` | `rgb(30, 32, 36)` | 深炭灰：底板 13.31:1 / 卡片 15.76:1 / 凹槽 12.70:1 |
| 次文字 | `--gw-text-muted` / `--gw-muted` / `--muted` | `rgb(75, 80, 88)` | 底板 6.62:1 / 凹槽 6.32:1 |
| 弱文字 | `--gw-text-faint` / `--faint` / `--gw-faint` | `rgb(94, 99, 108)` | 凹槽 4.70:1 / 底板 4.93:1（弱文字也不得低于 4.5） |
| 强调金（文字/图标/描边） | `--gold-primary`（`--gold-light`、`--sf-amber` 同值） | `rgb(117, 85, 28)`（古铜金） | 底板 5.58:1 / 凹槽 5.32:1；浅底严禁使用浅香槟金作文字色 |
| 古铜选中/悬停淡底 | `--gold-deep` / `--gold-dim` | `rgb(241, 232, 210)` / `rgb(117 85 28 / .12)` | 与古铜金文字组合 ≥ 5.6:1 |
| 金属主键帽与刻字 | `--gw-keycap-gold` + `--gw-engraved-text` | `rgb(212, 181, 108)` + `rgb(23, 17, 7)` | 金底深字 9.49:1；金色主按钮任何状态下不得反白 |
| 普通禁用按钮 | `--gw-button-disabled-bg` / `-text` / `-border` | `rgb(222, 221, 216)` / `rgb(82, 87, 95)` / `rgb(188, 190, 186)` | 禁用文字对比 **5.35:1**（禁用态同样 ≥ 4.5） |
| 禁用金键 / 危险键 | `--gw-button-disabled-gold-*` / `--gw-button-disabled-danger-*` | `rgb(232,224,204)`/`rgb(96,74,38)`；`rgb(244,226,224)`/`rgb(130,48,48)` | 对比 **6.37:1** / **6.96:1** |
| 成功 / 警告 / 错误 / 信息 | `--gw-success` / `--gw-warning` / `--gw-error`（`--gw-danger`） / `--gw-info` | `rgb(31, 107, 67)` / `rgb(138, 90, 0)` / `rgb(180, 35, 24)` / `rgb(15, 102, 110)` | 对应浅底 `rgb(231,245,237)` / `rgb(250,241,220)` / `rgb(253,236,234)` / `rgb(227,243,244)` 上均 ≥ 5.2:1；异步报错横幅与 `[role="alert"]` 强制消费错误 Token |
| 边框 | `--gw-border` / `--line` / `--border`；强边 `--gw-line-strong` / `--gw-border-strong` | `rgb(198, 196, 188)`；`rgb(158, 154, 144)` | 1px 实体暖灰细边，禁止在浅底残留 `border-white/10` 透明隐形边 |
| 焦点环 | `--gw-focus-color` | `rgb(117, 85, 28)` | 统一 `2px` 实线 `outline` + `outline-offset: 2px`（对比 5.58:1，键盘 `:focus-visible` 可见） |
| 阴影 | `--shadow` / `--shadow-strong` | `rgb(45 42 34 / .12)` / `rgb(45 42 34 / .18)` | 短距浅暖影，去黑色重阴影 |

**对比度红线**：正文、标签、列表、菜单项、提示、占位提示与**禁用态文字**相对其实际合成背景对比度必须 **≥ 4.5:1（WCAG AA）**；焦点环、选中描边、关键图标等非文本状态指示相对相邻表面 **≥ 3:1**。

### 8.3 共享入口、主题同步与持久化契约

1. **强制加载链**：每个产品 HTML（含 `web/asset-share.html` 与 embed）必须同时具备：
   - `<head>` 靠前位置的**首屏防闪烁内联脚本**（在样式与首帧绘制前同步读取 `localStorage.studio_theme`（兼容 `canvas_theme` / `theme`）并设置 `document.documentElement` 的 `data-theme`、`theme-light`/`theme-dark`、暗色 `studio-theme-dark` 与 `color-scheme`）；
   - `<script src="/static/js/core/theme.js?...">` 与 `<link rel="stylesheet" href="/static/css/base/hardware-tokens.css...">`（以及 `hardware-design-system.css`）。新增页面禁止只链 `theme.css` 而不接 `hardware-tokens.css` / `theme.js`。
2. **DOM 与广播契约**：`html` 与 `body` 的 `data-theme` 同步切换（个别内嵌/分享页仅在 `html` 设置 `data-theme` 时，`html[data-theme]` 为权威锚点，`body[data-theme]` 允许为 `light`/`dark` 或 `null`，不得与 `html` 冲突）；跨页、刷新与同页切换触发 `studio-theme-change` 事件与同源 `postMessage({type:'studio-theme', theme})` / `storage` 同步，内嵌 iframe 随宿主一致变为亮色。
3. **持久化读写异常安全降级（与 QIN-613 兼容）**：
   - 读取异常（如 `getItem` 抛 `SecurityError`）安全降级为 `dark`，页面正常渲染暗色且零未捕获异常；
   - `theme.js` 保持 QIN-613 契约：`StudioTheme.set()` 写 `localStorage` 抛错（如 `QuotaExceededError`）时回滚三个存储键到原值并抛出原始异常，**不得**为吞错而修改 `theme.js` 破坏 `qin-613` 测试；
   - 所有 UI 切换入口（按钮点击、快捷键调用）在业务调用边界以 `try/catch` 捕获 `StudioTheme.set()` 异常并给出可读失败提示（如「保存主题偏好失败，请检查存储设置。」），保证无未捕获 `pageerror`、无半写入脏键、DOM 主题回滚一致。

### 8.4 开发硬约束与防退化红线

1. **必须消费语义 Token**：新样式一律使用 `var(--chassis-bg)`、`var(--gw-surface-panel)`、`var(--gw-surface-card)`、`var(--gw-surface-overlay)`、`var(--gw-control-bg)`、`var(--gw-text)`、`var(--gw-text-muted)`、`var(--gold-primary)` 等；新增 CSS 色值优先 `var(--token)` 或受控 `rgb(...)`，非 vendor CSS 6 位 hex 总数不得突破 `ui-governance.test.mjs` 棘轮（当前上限 **2813**，本票新增 6 位 hex 为 0）。
2. **严禁裸写无亮色映射的暗底亮字工具类**：新模板与新组件禁止直接使用无亮色映射的 `bg-[#07080b]`、`bg-[#0a0c10]`、`bg-[#090a0d]`、`bg-black/*`、`text-white`、`text-slate-100`、`text-slate-200`、`text-slate-300`、`border-white/10`，以及等效的硬编码暗色内联 `style`。`hardware-design-system.css` 与各页面 CSS 末尾的 `html[data-theme="light"]` 兼容覆写层仅用于兼容存量类名和业务 JS 运行时动态模板，不构成新增许可。
3. **存量只降不升棘轮**：11 个目标 HTML 的上述硬编码工具类逐文件计数上限由 `tests/frontend/qin-772-full-light-theme-coverage.test.mjs` 锁死（只降不升）；清理存量时应保持暗色像素等价，无法保证暗色等价的节点保留原类并由亮色作用域规则覆写。
4. **壳层与样式表契约**：
   - 禁止在 `workspace-pages.css` 写入无作用域 `color-scheme: light` 或全局 `body` 背景覆盖（遵守 `qin-492` 契约）；`theme.css` 的 QIN-613 钉住字符串保持原样，实际底板由后加载的 `hardware-design-system.css` 以 `html[data-theme="light"] body` 接管。
   - 对运行时动态插入样式表（`omnibar.css`、`asset-transfer.css`、`projects.css` 等）的覆写必须放在**各自文件末尾**并以 `html[data-theme="light"]` 提高特异度（必要时 `!important` 且仅作用于颜色/背景/边框/阴影属性），不修改布局尺寸、定位、`z-index` 或交互逻辑。
   - 不得引入任何外部 CDN、第三方 CSS 框架或重型前端框架。

### 8.5 与 GW-UI-FW-01、GW-UI-SEL-01 的关系及豁免边界

1. **与 `GW-UI-FW-01`（弹窗 / 抽屉 / 菜单物理交互）**：本标准只定义浅色材质、颜色与对比度，不改变 `GW-UI-FW-01` 的显式关闭按钮、`Escape` 只关最顶层、外部点击不穿透、焦点捕获/返还契约。浅色下对话框/抽屉面板使用 `--gw-surface-overlay` 或 `--gw-surface-card`、1px `--gw-border` 边与古铜焦点环；模态/抽屉/Omnibar 遮罩允许为半透明深灰 `rgb(30 32 36 / .28)`。
2. **与 `GW-UI-SEL-01`（`GWNativeSelect` 自绘下拉）**：不修改 `gw-native-select.css` / `gw-native-select.js` 的组件结构与 DOM，依靠亮色 Token 层与 `hardware-design-system.css` 亮色桥接规则消费 `--gw-surface-overlay`（`rgb(255,255,255)`）/`--card`、主字色 `--gw-text`（`rgb(30,32,36)`）与古铜选中/悬停色 `--gold-primary`（配 `rgb(241,232,210)` 淡金棕底，对比 5.6:1），分组标签 `.gw-select-group-label` 使用规范深灰 `rgb(55, 65, 81)`；触发器箭头 `stroke` 同步深色。禁用触发器与禁用选项不使用 `opacity: 0.5` 半透明稀释对比度，而是 `opacity: 1` 搭配 `--gw-button-disabled-bg`（`rgb(222,221,216)`）+ `--gw-button-disabled-text`（`rgb(82,87,95)`，5.35:1）/ 禁用文字 `--gw-text-muted`。对局部容器自定义 `--text-main` / `--text-muted`（如 `.workflow-workbench`）须在该容器亮色规则中归一化为 `--gw-text` / `--gw-text-muted`，防止变量继承截断把组件字色染白。验收必须实测 `.gw-select-trigger`（`role="combobox"`）和展开后的 `.gw-select-menu` / `role="option"`（含选中、悬停高亮、禁用）在亮色下对比度 ≥ 4.5:1，不得出现系统原生浅蓝选中块或深色弹层残留；透明原生 `<select>` 仅作值载体不参与暗块误判。
3. **显式豁免白名单（窄而封闭，测试同时断言豁免数量上限防滥用）**：
   - **媒体与色彩审阅内容**：`video`、分享舞台画布（`.share-stage canvas`）、审阅媒体预览等纯媒体像素元素本身（媒体内容不随 UI 主题反色）；
   - **全屏专业暗房 `.gw-coverflow--fullscreen`**：按已批准设计表裁决保留 QIN-589 的全屏专业暗房媒体审阅舞台深色（仅豁免 `.gw-coverflow--fullscreen` 作用域内的暗色背景块，文字对比度仍照常受检；**非全屏/嵌入式 Coverflow 容器、工具条与卡片不在豁免之列**，必须翻浅）；
   - **硬件灯效与遮罩自身**：顶栏 `.orb-core` 微球核心、面积 ≤ 400px² 的 LED 指示灯（`led`/`status-led`/`knob-led`/`lamp-indicator`）、模态/Omnibar 半透明遮罩层自身（**仅遮罩自身豁免，其内部面板与文字一律全检**）；
   - **装饰水印**：分享页 `.share-stage > .share-watermark` 背景装饰水印仅豁免文字对比度（豁免计数 ≤ 1），其余任何文本一律不豁免。

### 8.6 双主题验收与 CI 门禁

1. **PR 双主题交付硬要求**：所有涉及页面、组件或主题 Token 的 PR 必须同时提交 `dark` 与 `light` 两套真实浏览器验收证据：
   - `light`：验证 `--chassis-bg` 等语义 Token 解析为上述浅底值、页面与同源 iframe 计算背景为浅底深字、WCAG AA ≥ 4.5:1、无未豁免暗色块（暗块判定面积阈值 ≥ 300px²，排除抗锯齿细线）；
   - `dark`：关键 Token（`--chassis-bg`、`--panel-dark`、`--card-start`、`--gw-surface-bg`、`--gw-text`、`--gold-primary`、`--gw-settings-card-background`）、代表性探针（顶栏、侧栏、卡片、输入框、按钮）与 `body` 背景相对当前 `origin/master` 基线零漂移，证明默认黑金视觉零回退。
2. **强制宽度与状态覆盖**：至少覆盖 **724 / 900 / 1440 / 1920** 四档宽度（含 1920 才显示的顶栏 FLUX 推子 `.gw-shell-fader`）与以下状态：
   - 导航/胶囊选中态、卡片选中、树节点激活、按钮 hover / active / 禁用态与键盘 Tab `:focus-visible` 焦点环；
   - 主弹窗、Omnibar、右键整理/结构/工作流上下文菜单、整理对话框与整理 Toast（含撤销按钮悬停态）、日历弹窗、业务报错横幅与 Toast（模拟异步 503/保存失败）；
   - 分享页加载中、密码输入、错误密码、验证中、解锁成功、免密解锁、无效令牌错误 7 态（亮态全验 + 暗态回归）；
   - 主题切换 `dark ↔ light` 即时生效、刷新冷读 `studio_theme=light` 首帧无暗闪（`data-theme` 写入历史中不出现 `dark`）、跨页导航保持与 `localStorage` 异常降级。
3. **CI 窄测与卫生门禁**：提交前至少通过：
   - `node --test tests/frontend/qin-772-full-light-theme-coverage.test.mjs tests/frontend/qin-492-workspace-pages-theme.test.mjs tests/frontend/qin-613-theme-preference-fix.test.mjs tests/frontend/ui-governance.test.mjs tests/frontend/qin-645-signal-flow-retired.test.mjs tests/frontend/qin-631-native-select-pilot.test.mjs`
   - `python -m pytest -q tests/hygiene`
   - 浏览器验收必须在真实 Chromium 中运行且**禁止以环境缺浏览器为由 skip 放行**（系统 Chrome 不可用时回退 Playwright 自带 Chromium，两者均失败则测试非零退出失败）。

## 9. 全站顶栏中心信息栏统一规范（GW-UI-TOPBAR-01）

> **规范编号**：`GW-UI-TOPBAR-01`（QIN-820 / Issue #1189 起强制）
> **权威实现载体**：`web/css/base/hardware-design-system.css`、`web/js/core/workbench-shell.js`、`web/js/core/hardware-telemetry.js`、`web/pages/*.html`（全站 9 主页面）。

### 9.1 9 页顶栏结构与纯中文模块标题
1. 全站 9 个主页面上层顶栏统一采用 `.master-deck-upper` / `.master-deck-upper-left` / `.gw-topbar-msg-slot` / `.master-deck-upper-right` 三簇结构，禁止局部页面使用 `.master-deck-upper-right { margin-left: auto }` 压左。
2. 中心主屏（`.gw-topbar-msg-bar`）采用纯中文模块标题：`总控中心`、`项目中心`、`《项目名》· 剧集制片`、`智能体`、`分镜画布`、`资产库`、`协作审阅`、`《项目名》· 工作流`、`系统设置`。健康探针状态由左侧 `#gwOnlineStatus` 唯一承载，禁止覆盖顶栏中心标题文本与颜色。
3. 项目页（`production.html` / `workflow.html`）将项目标题收进统一中心主屏内，左右外侧仅保留对称 `.btn-hw-round` 圆形切项目键帽。

### 9.2 垂直对齐、固定居中槽与零跳动契约
1. `.gw-topbar-msg-bar` 高度统一锁定 `42px`；`[data-gw-topbar-status]` 固定 `display: inline-flex; align-items: center; height: 100%; overflow: hidden; text-overflow: clip !important;`，内层 `[data-gw-topbar-runner]` 固定 `display: inline-block; overflow: visible !important; text-overflow: clip !important; vertical-align: middle;`，确保垂直对齐偏差 `<= 1.5px` 且超长仅走跑马灯滚动、不用省略号。
2. 取消 15 秒空闲自动收起与 `.is-bar-collapsed` / `is-title-trailing` 布局切换；宽屏（`> 900px`）下主屏按对称可用净空锁定稳定宽度区间并首帧居中（`|barCenterX - headerCenterX| <= 2px`），由带能力守卫的 `ResizeObserver` / `document.fonts.ready` / `rAF` 维持净空同步。
3. `hardware-telemetry.js` 缓存最近已验证的在线状态与硬件读数（401/403/登出立即清空），SPA 切页 `refreshForRoute()` 先同步回放再静默刷新，杜绝切页瞬间回滚 `探测中…` / `未接入`。

### 9.3 `GWTopbarStatus` 统一消息总线
1. `window.GWTopbarStatus.announce(message, options)` 支持 `phase`（`idle` | `progress` | `done`）、4 种语义 `tone`（`info` | `success` | `warning` | `danger`，全部消费 `hardware-tokens.css` 语义变量，零硬编码 hex，双主题 WCAG AA `>= 4.5:1`）、`durationMs` 及内联动作按钮 `action: { label, onClick }`（`.gw-topbar-action-btn`，点击执行回调后若代际未变化则确定性收口回 `idle`）。
2. 悬停或键盘聚焦顶栏主屏/动作按钮自动暂停 `done` 回空闲倒计时，离开且失焦后按剩余时长恢复；`prefers-reduced-motion: reduce` 关闭过渡动画。
3. 导出 `window.showWorkbenchToast(message, isError, actionLabel, onAction, durationMs)` 转发至 `GWTopbarStatus.announce`，并支持同源 `embeds/` 子帧通过 `window.top.GWTopbarStatus` 或经 `event.origin === window.location.origin` 校验的 `postMessage`（`type: 'gw-topbar-status'`）上报状态。
