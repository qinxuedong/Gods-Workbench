# QIN-680 DoD 4.3 反证记录（真实浏览器用例）

基线（变异前）SHA256：

```
c83a615d75ef97fea012fe79b9ca7a1f7d5e1e63856eef9ae1db6954e5d3d37b  web/pages/assets.html
85d20a7177e8a597d348c8f3df92ba677098507ed607b3bdbaa55fc7a47ed078  web/css/pages/asset-manager.css
```

基线结果：`tests/e2e/test_qin680_asset_sidebar_footer_browser.py` → `3 passed`（补独立页用例后为 `4 passed`）。

## 变异 1：移除页脚「建议」按钮的点击绑定

- 变异：删除 `web/pages/assets.html` 中 `onclick="WorkbenchAssets.openGovernanceFromShell(this)"`。
- 预期：真实点击不再打开治理抽屉。
- 实际：`test_qin680_footer_real_dom_behavior` 失败：

```
AssertionError: Locator expected to be visible
Locator: locator("#assetVaultFrame").content_frame.locator("[data-governance-drawer-dialog]")
Error: element(s) not found
```

- 说明：失败来自真实点击后的 DOM 行为，不是源码文本断言；旧测试的源码正则不会捕获该类破坏。
- 还原：`git checkout -- web/pages/assets.html`，`sha256sum -c` 两项 OK，`git diff --quiet` 通过。

## 变异 2：把治理浮层改回右贴边

- 变异：`web/css/pages/asset-manager.css` 的 `.governance-drawer-overlay` 中 `justify-content:center` → `justify-content:flex-end`。
- 预期：浮层水平中心偏移超阈值。
- 实际：`test_qin680_footer_real_dom_behavior` 失败：

```
AssertionError: {'present': True, 'host': {'width': 1504, 'height': 884},
 'rect': {'left': 720, 'top': 62, 'right': 1480, 'bottom': 822, ...}, 'centerDeltaX': 348, ...}
assert 348 <= 2
```

- 还原：`git checkout -- web/css/pages/asset-manager.css`，`sha256sum -c` 两项 OK，`git diff --quiet` 通过。
- 还原后复跑：`3 passed`（完整文件 `4 passed`）。

## 结论

新浏览器用例绑定真实 DOM 与真实交互：去掉点击绑定、撤销居中样式都会红；还原后复绿。源码正则用例仅作补充。
