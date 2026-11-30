# QIN-682 返工证据（PR #874 head `fd87ebd5`，rebase 到 master `e2fcc029`）

QA 第 1 轮两条阻断的复现与修复读数。夹具与 QA 完全同构：允许根 `<挂载>` 下登记来源
`lib-a`（13 张：根目录 5 + `studio-a/shot-01` 2 + `studio-b/shot-02` 6）与 `lib-b`（2 张），
真实索引、真实 Chromium。此布局下索引 `canonical_relpath` 相对允许根、带 `lib-a/` 前缀
（QA 两处阻断的共同根因），而左栏树的磁盘浏览以来源物理路径为基 —— 两套口径打架。

## 修复后读数（report.json 为原始数据）

- **AC1**：文件夹分组三个分节带标题 = `根目录`(7) / `studio-a/shot-01`(2) / `studio-b/shot-02`(6)
  —— 相对来源根路径 + 「根目录」，不再是 `lib-a/...` 前缀文案。13 个用例（四模式 + 列表 +
  724/900/1440/1920 × dark/light 八格）标题覆盖 0、文字溢出 0、竖向引导 1px、横向溢出 0。
- **AC2**：素材来源 = `lib-a`(13) / `lib-b`(2)，按来源显示名分节。
- **AC6**：点选左树 `studio-a` → **2 张**（QA 实测 0 张）；树计数 `studio-a 2` / `studio-b 6`
  （QA 实测 0）；`shot-01` 子层可展开（此前懒加载拼错路径 404）。四种分组模式切换后
  筛选保持（cards=2、treeActive=studio-a），文件夹模式标题 `studio-a/shot-01`。
  发给 `/api/asset-registry/assets` 的 `folder_path=lib-a/studio-a`（剥口径展示、
  原始口径取数，`registryExpandFolderPathForQuery` 收口）。

## 反证

7 组变异逐条必红并 `git checkout --` 还原（`git status` CLEAN，还原后 16 例复绿）：
M1 退回单网格标题（11 红）、M2 分组放开虚拟化（1）、M3 删横线（3）、M4 删金线（1）、
M5 分组名改短名（4）、M6 剥前缀退化为恒等（13）、M7 `folder_path` 漏加前缀（14）。

## 门禁

- 前端全量 node：**1313/1313**（退出码 0）
- `pytest tests/hygiene`：**113 passed**；`cleanroom_admission.py` 通过（admitted_files 114、union digest 不变）
- 新测试 16 例（口径 3 例为返工新增：剥前缀 exact/names、剩余段保留、folder_path 还原）
- QIN-595 / 659 / 660 沙盒按无前缀恒等补最小 stub，断言未改

## AC7 出图窗口补证（QA r2 BLOCKED 缺口，report-ac7.json 为原始数据）

QA r2 结论 BLOCKED 的缺口是「缩略图仍在出图时点击」没抓到窗口。补证方式：`page.route`
挂起 studio-b/shot-02 六张图的 `/api/media-preview` 请求（10 个请求保持真实网络 pending，
非页面内 sleep 桩），页面初始即为「9 张已出图 + 6 张出图中」的真实窗口（截图
`a1b-window-open-pending-visible.png`：studio-b/shot-02 组 6 张占位空框与上方
studio-a/shot-01 组 2 张已出图蓝卡同屏）。窗口 5.8 秒内依次点击：

- **A. 已出图卡片**（lib-b 紫卡）：`click()` 返回后立即读，单选态（`.active`）当次生效
  =1，选中浮窗 `.registry-card-selection-overlay` 当次出现（截图 `a2-*.png` 金色高亮边框）。
- **B. 工具栏「分组」下拉** 文件夹→素材来源：下拉文案当次变为「素材来源」，分节带当次
  重排为 `lib-a` / `lib-b`；窗口前已出图的 src 集合切分组后全部仍 `complete && naturalWidth>0`
  （decodedKept=true），且窗口内对已出图资产的新 media-preview 请求为 **0 条**——
  没有任何「打回占位再加载」（截图 `a3-*.png`）。
- **C. 左栏目录 studio-a**：`/api/asset-registry/assets` 列表请求当次发出（窗口内 1 条，
  t 落在窗口区间），树选中 `studio-a`，列表当次刷新（截图 `a4-*.png`）。

窗口结束后放行挂起请求，studio-b 六张占位陆续真实出图（`a5-*.png`），证明窗口真实存在。
结论：AC7「缩略图仍在出图时，卡片、左栏目录、工具栏点击须当次手势可用，且已出缩略图
不打回占位」在 head `fd87ebd5` 网页侧成立。Windows 桌面安装运行时对照仍留 QA 复测。

取证脚本（挂起 route + 手势读数）：worktree `.local/qa-682/evidence-ac7.py`，
`QA_PORT=2093`，dev 运行时三根为 `.local/runtime-dev/` 固定子目录。
