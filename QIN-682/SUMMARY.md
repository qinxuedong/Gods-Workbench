# QIN-682 返工证据（PR #874 head `871e3805`，rebase 到 master `000d29dd`）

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
