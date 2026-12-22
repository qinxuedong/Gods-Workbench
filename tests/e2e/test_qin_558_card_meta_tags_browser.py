"""QIN-558（Issue #626）：标准模式卡片标签显示面板真实浏览器 E2E。

覆盖：
- 真实后端 view=card 投影 has_prompt: True（不透传原始 prompt）且前端渲染 ComfyUI / 提示词 标签；
- 打开「标签显示」面板后复选框可正常取消/勾选（不被 floating-dismissal.js 吞掉点击）；
- 取消/勾选立即生效并持久化到 localStorage（asset_registry_card_meta_tags_v1），刷新冷读保持；
- 按 Escape 与点击外部均可关闭面板；
- localStorage.setItem 抛错时回滚复选框并显示 .registry-meta-tags-error 错误提示。
"""

from __future__ import annotations

import json

import pytest
from workflow_support import goto_ready, settings_browser


def test_qin_558_meta_tags_panel_real_browser(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    with settings_browser(monkeypatch, tmp_path) as (page, base, _errors, _):
        image_payload = {
            "name": "temple_gold.png",
            "kind": "image",
            "project_id": "prj-0001",
            "width": 1920,
            "height": 1080,
            "size_bytes": 2 * 1024 * 1024,
            "metadata": {
                "width": 1920,
                "height": 1080,
                "generation": {
                    "prompt": "cinematic golden hour mountain temple",
                    "comfyui": {"source": "gw-workflow", "workflow_id": "wf-001"},
                },
            },
        }
        resp = page.context.request.post(
            f"{base}/api/asset-registry/assets/import",
            data=json.dumps({"items": [image_payload]}),
            headers={"Content-Type": "application/json", "Origin": base},
        )
        assert resp.status == 200, f"导入图片资产失败: {resp.text()}"
        asset_id = resp.json()["asset_ids"][0]

        # 确认真实 view=card 接口仅投影 has_prompt: True，不泄露原始 prompt 文本
        list_resp = page.context.request.get(
            f"{base}/api/asset-registry/assets?limit=20&offset=0&view=card&project_id=prj-0001"
        )
        assert list_resp.status == 200
        matched = [item for item in list_resp.json().get("items", []) if item.get("asset_id") == asset_id]
        assert matched, "view=card 未返回刚导入的图片资产"
        gen = (matched[0].get("metadata") or {}).get("generation") or {}
        assert gen.get("has_prompt") is True
        assert "prompt" not in gen

        goto_ready(page, f"{base}/static/embeds/asset-manager.html")
        card_selector = f'[data-registry-card="{asset_id}"]'
        page.locator(card_selector).wait_for(state="visible", timeout=15000)

        # 从默认简洁模式切至标准模式
        if page.locator('[data-registry-simple-toggle][aria-pressed="true"]').count() > 0:
            page.click('[data-registry-simple-toggle]')
            page.locator('[data-registry-simple-toggle][aria-pressed="false"]').wait_for(state="visible", timeout=10000)

        # 初始应展示 ComfyUI 与 提示词 标签
        page.locator(f'{card_selector} [data-registry-meta-tag="comfyui"]').wait_for(state="visible", timeout=10000)
        page.locator(f'{card_selector} [data-registry-meta-tag="prompt"]').wait_for(state="visible", timeout=10000)

        # 打开「标签显示」面板，确认无 role="dialog" 误接管
        page.click('[data-registry-meta-tags-toggle]')
        panel = page.locator('[data-registry-meta-tags-panel]')
        panel.wait_for(state="visible", timeout=5000)
        assert panel.get_attribute("role") != "dialog"

        # 取消勾选 comfyui：立即生效并写入 localStorage
        comfy_cb = page.locator('[data-registry-meta-tag-checkbox="comfyui"]')
        assert comfy_cb.is_checked()
        comfy_cb.uncheck()
        assert not comfy_cb.is_checked()
        assert page.locator(f'{card_selector} [data-registry-meta-tag="comfyui"]').count() == 0
        stored_raw = page.evaluate("() => localStorage.getItem('asset_registry_card_meta_tags_v1')")
        assert stored_raw, "取消勾选后未写入 localStorage"
        stored = json.loads(stored_raw)
        assert "comfyui" not in stored["categories"]["all"]
        assert "prompt" in stored["categories"]["all"]

        # 按 Escape 关闭面板
        page.keyboard.press("Escape")
        panel.wait_for(state="hidden", timeout=5000)

        # 再次打开并点击外部关闭
        page.click('[data-registry-meta-tags-toggle]')
        panel.wait_for(state="visible", timeout=5000)
        page.click('#registrySearch')
        panel.wait_for(state="hidden", timeout=5000)

        # 刷新冷读验证持久化
        goto_ready(page, f"{base}/static/embeds/asset-manager.html")
        page.locator(card_selector).wait_for(state="visible", timeout=15000)
        if page.locator('[data-registry-simple-toggle][aria-pressed="true"]').count() > 0:
            page.click('[data-registry-simple-toggle]')
            page.locator('[data-registry-simple-toggle][aria-pressed="false"]').wait_for(state="visible", timeout=10000)
        page.locator(f'{card_selector} [data-registry-meta-tag="prompt"]').wait_for(state="visible", timeout=10000)
        assert page.locator(f'{card_selector} [data-registry-meta-tag="comfyui"]').count() == 0

        # 模拟 localStorage.setItem 抛错：回滚复选框并显示错误提示
        page.click('[data-registry-meta-tags-toggle]')
        panel.wait_for(state="visible", timeout=5000)
        page.evaluate("() => { Storage.prototype.setItem = () => { throw new Error('quota'); }; }")
        prompt_cb = page.locator('[data-registry-meta-tag-checkbox="prompt"]')
        assert prompt_cb.is_checked()
        prompt_cb.click()
        assert prompt_cb.is_checked(), "保存失败时复选框应回滚到原状态"
        page.locator('.registry-meta-tags-error').wait_for(state="visible", timeout=5000)
        assert "本地偏好保存失败" in page.locator('.registry-meta-tags-error').inner_text()
