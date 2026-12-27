import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const homeController = readFileSync("web/js/controllers/home-controller.js", "utf8");
const settingsController = readFileSync("web/js/controllers/settings.js", "utf8");

test("QIN-809: home-controller 接入真实桌面更新命令并移除占位 alert", () => {
  assert.doesNotMatch(homeController, /alert\('当前固件已是最新正式版本'\)/);
  assert.match(homeController, /id="gwCheckUpdateBtn"/);
  assert.match(homeController, /id="gwInstallUpdateBtn"/);
  assert.match(homeController, /invoke\('check_for_updates'\)/);
  assert.match(homeController, /invoke\('install_update'\)/);
  assert.match(homeController, /请在桌面客户端中检查更新/);
  assert.match(homeController, /正在下载并校验更新…/);
});

test("QIN-809: settings.js 接入真实桌面更新命令并移除 parent.checkForUpdates 占位", () => {
  assert.doesNotMatch(settingsController, /parent\.checkForUpdates/);
  assert.match(settingsController, /id="checkUpdate"/);
  assert.match(settingsController, /id="installUpdate"/);
  assert.match(settingsController, /invoke\('check_for_updates'\)/);
  assert.match(settingsController, /invoke\('install_update'\)/);
  assert.match(settingsController, /请在桌面客户端中检查更新/);
  assert.match(settingsController, /正在下载并校验更新…/);
});
