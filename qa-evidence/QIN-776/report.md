# QIN-776 验收证据包（GW-DoD-v1）

- 关联 Issue：#1099（QIN-776）
- 关联 PR：#1100
- 绑定业务分支 head：`8e7c517be0da3c717e640b9f6b6aa7411ea7073f`
- 产品文件 `web/js/modules/episode-pipeline.js` Git blob：`ae7213aee80155b8f843c2b9e7db2c9078b923eb`（SHA-256：`8f7afe90684ca612e745253e23767f4a138f40d02d2f86a6a947f13d34ba42f2`）
- 采集方式：隔离 `--test` 沙盒（独立临时数据目录与独立回环端口，全程不触碰生产 2077 实例）+ 本地 OpenAI 兼容 SSE 模型桩（记录后端真实发出的 HTTP `messages`）+ `ego-browser` 真实页面点击与视口/主题切换。

## 目录说明

- `qw776-prompt-source-<width>-<theme>.png`：内置默认模板兜底场景在 724 / 900 / 1440 / 1920 × dark / light 共 8 组截图。
- `matrix-metrics-builtin.json`：上述 8 组的 `getComputedStyle` 计算样式、DOM 几何、`data-theme`、横向溢出检查与提示词来源文案回读。
- `builtin-generated-1440-dark.png`：空库内置兜底下真实点击「生成结构化大纲」成功并落盘渲染（`shots[0].index === 0`）。
- `substep2-after-outline-1440-dark.png`：点击「步骤 2 分镜节拍拆解」胶囊后进入子步骤 2，「确认大纲并拆分分镜」按钮启用（`disabled: false`）。
- `one-based-guard-1440-dark.png`：模型仍返回从 1 开始编号时，界面明确报错「分镜规划返回格式不正确：shots[0].index 必须为 0」且不覆盖已保存旧大纲。
- `custom-library-1440-dark.png` / `custom-library-1440-light.png`：通过真实后端接口创建自定义库与条目后，页面链路来源显示为「剧集导演专属提示词库 · 剧集分镜规划专属提示词」并成功生成。
- `system-prompt-proof.json`：从模型桩收到的真实上游 `/v1/chat/completions` 请求体中提取的 `system` 消息长度与摘录（证明后端真实收到并转发了非空 system_prompt，非前端内存拦截）。
- `MUT-*.patch` / `MUT-*-red.log` / `MUT-*-green.log`：在最终 head 上复跑的 3 组改坏补丁、红/绿完整测试日志（已脱敏本地绝对路径）。
- `mutation-final-summary.json`：3 组改坏反证汇总（含精确行号、红绿退出码、恢复前后 SHA-256 一致性）。
- `narrow-node-ticket.log`、`narrow-node-related.log`、`narrow-pytest.log`：票面与受影响基线窄测原生日志（脱敏路径）。
