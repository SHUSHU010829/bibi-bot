import "../../testing/homeGuild";
import { test } from "node:test";
import assert from "node:assert/strict";
import dungeonCmd = require("../../commands/mining/dungeon");
import { isReplacedComponent } from "../town/cutover";
import { potionSettingsButton } from "./potionSettings";

// 設定檔裡的開鎮時間一到，「開鎮前」的測試不能跟著變
process.env.TOWN_OPEN_AT = "never";

type Status = Parameters<typeof dungeonCmd.buildSettingsPanel>[1];
const panel = (autoPotion: boolean) =>
  JSON.stringify(dungeonCmd.buildSettingsPanel("1", { autoPotion, autoPotionTier: "smallest" } as Status).toJSON());

test("開鎮前的設定面板照舊", () => {
  const json = panel(false);
  assert.match(json, /自動體力藥水/);
  assert.match(json, /回主面板/);
});

test("開鎮後仍能打開生命藥水設定，且不出現已停用的按鈕", () => {
  process.env.TOWN_OPEN_TO_ALL = "true";
  try {
    const { custom_id } = potionSettingsButton("1").toJSON() as { custom_id: string };
    assert.equal(isReplacedComponent(custom_id), false);
    const json = panel(false);
    assert.match(json, /⛔ 關閉/);
    assert.doesNotMatch(json, /體力|手動補血/);
    const ids = [...json.matchAll(/"custom_id":"([^"]+)"/g)].map((m) => m[1]);
    assert.equal(ids.length, 2);
    assert.deepEqual(ids.filter(isReplacedComponent), []);
  } finally {
    delete process.env.TOWN_OPEN_TO_ALL;
  }
});
