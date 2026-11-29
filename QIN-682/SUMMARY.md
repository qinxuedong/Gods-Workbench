# QIN-682 / Issue #870 只读证据

真实实例（本地 dev 沙盒，真实索引 13 条素材 = 96×72 起的 PNG 夹具，三个父目录：
根目录 2 条 / studio-a/shot-01 6 条 / studio-b/shot-02 5 条），真实 Chromium，
`/static/asset-manager.html?embedded=1`，1440×900 起测。

## 改前（origin/master）

- `before-grid-1440-dark.png`：分组下拉已选「文件夹」，内容区仍是整片平铺，标题被卡片整条盖住。
- `724-before.png`：同一状态在 724 宽下的形态（标题完全不可见）。
- `before-measure.json`：标题盒 28px 高，但分别被 6 / 6 / 1 张卡片覆盖（`cardOverlap`）。

## 改后（PR head）

- `02-folder-1440-dark.png`：3 个分组，标题行「圆点 + 文件夹图标 + 分组名 + 计数 + 横线」，左侧 1px 金色竖向引导贯穿整组。
- `724-after.png`：724 宽下同样成立（2 列瀑布流，标题完整）。
- `01-none-1440-dark.png`：切回「不分组」后标题、横线、竖向引导全部消失，回到平铺。
- `03-source-1440-dark.png`：素材来源只剩单库一组时，标题仍可见（未被压没）。
- `04-custom-1440-dark.png`：自定义分组无命名组时全部归入「未分组」，标题同样可见。
- `05-folder-list-1440-dark.png`：列表视图复用同一套分节语言（圆点 + 名称 + 计数 + 横线 + 竖向引导）。
- `07-tree-filter-folder.png`：左栏选中 studio-a 后切分组，筛选不被丢弃（6 条素材在四种模式下不变）。
- `06-matrix-<宽>-<主题>.png`：724 / 900 / 1440 / 1920 × dark / light 共 8 格。
- `report.json`：13 个用例的原始读数（标题高度、文案、计数、横线宽度、引导宽度与渐变、标题与卡片重叠数、内容区横向溢出）。

## 汇总判据（全部用例）

```
标题被卡片覆盖：改前 6 / 6 / 1  →  改后 0（13 个用例逐个检查）
标题高度：28px；文字溢出 scrollWidth-clientWidth：0
竖向引导：width 1px，linear-gradient(rgba(201,168,88,.62) → .10)
内容区横向溢出 scrollWidth-clientWidth：0（含 724 宽）
```

本目录只作只读证据，不参与合并；图片与 JSON 均为本地夹具产物，不含任何本机绝对路径。
