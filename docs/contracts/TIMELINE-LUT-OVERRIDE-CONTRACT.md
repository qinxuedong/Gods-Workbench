# 时间线片段 LUT 覆盖契约（QIN-555）

## 范围

本文定义 OpenFilm `timeline_manifest` 中单个片段的 `overrides.lut` 数据结构、写入校验、旧裸字符串拒绝与迁移策略，以及与下游母带导出（`QIN-556 / #621`）的衔接约定。本契约仅约束时间线清单持久化与前端编辑，不触发任何 ffmpeg 滤镜或外部渲染任务。

## 标准数据结构

片段 `overrides.lut` 必须引用已在资产库登记的 `kind="lut"` 资产（禁止以裸文件名作为唯一依据）：

```json
{
  "overrides": {
    "lut": {
      "lut_asset_id": "asset-lut-0001",
      "intensity": 1.0
    }
  }
}
```

- `lut_asset_id`（必填）：非空 ASCII 稳定资产 ID（不含空白、`/`、`\`、`:`），必须在 `asset_registry` 中存在、未删除/未入回收站且 `kind == "lut"`。
- `intensity`（可选）：有限浮点数，范围 `[0.0, 1.0]`，默认 `1.0`；拒绝布尔值、`NaN`、`Inf` 及越界值。
- 清除语义：传入 `overrides.lut = null` 或移除 `lut` 键，持久化后 `overrides` 中不再保留 `lut` 键。

## 写入校验与错误码

所有 `POST`/`PUT /api/episode-pipelines/{pipeline_id}/timeline-manifest`（及其别名）与 `apply_timeline_clip_lut` 持久化入口均执行以下校验：

| 条件 | HTTP 状态码 | 错误码 | 说明 |
|---|---|---|---|
| `lut_asset_id` 对应资产不存在、已软删或已入回收站 | `404` | `LUT_ASSET_NOT_FOUND` | 拒绝写入，原清单不变 |
| `overrides.lut` 为裸字符串、非对象、含未知字段、`lut_asset_id` 非法、`intensity` 非法/越界、或资产 `kind != "lut"` | `400` | `INVALID_TIMELINE_LUT` | 拒绝写入，原清单不变 |
| `PUT` 缺失或过期 `expected_version` | `400` / `409` | `EXPECTED_VERSION_REQUIRED` / `VERSION_CONFLICT` | 保持既有 CAS 乐观并发行为，不静默覆盖 |

## 旧裸字符串（Legacy LUT）策略

- **写入明确拒绝**：`POST`/`PUT` 写入携带字符串型 `overrides.lut`（如 `"golden-hour.cube"`）一律返回 `400 INVALID_TIMELINE_LUT`。
- **历史快照读取兼容**：`GET /api/episode-pipelines/{pipeline_id}/timeline-manifest` 读取历史已落盘清单时保持只读兼容不报错；前端制片页选中携带旧版字符串 LUT 的片段时明确提示「旧版未登记 LUT，请重新选择已登记资产或清除」。
- **显式迁移辅助**：`gw.episode_pipeline.service.migrate_legacy_lut_override` 仅在已登记 `kind == "lut"` 资产中按文件名唯一定位到目标时转换为 `{"lut_asset_id": ..., "intensity": 1.0}`；缺失返回 `404 LUT_ASSET_NOT_FOUND`，同名冲突返回 `409 LEGACY_LUT_AMBIGUOUS`。

## 与下游母带导出（QIN-556 / #621）的衔接

本票不修改 `gw/media/ffmpeg_master.py`；当前母带导出遇到 `overrides.lut` 仍保持返回 `UNSUPPORTED_TIMELINE_LUT`。下游 `QIN-556` 可直接读取 `clip["overrides"]["lut"]["lut_asset_id"]` 与 `clip["overrides"]["lut"]["intensity"]`，定位已登记 `.cube` 文件并接入 ffmpeg `lut3d` 滤镜。
