import { test } from "node:test";
import assert from "node:assert/strict";
import { isReplacedCommand, isReplacedComponent } from "./cutover";
import { bossFloor, farmRotMs, isRetiredShopType } from "./liveRules";
import { taperedAmount } from "./sellTaper";
import { formatBanquetBuff } from "../buff/buffLabels";
import { foodBuffLabel } from "../fishing/cookService";

const live = (on: boolean) => {
  if (on) process.env.TOWN_OPEN_TO_ALL = "true";
  else delete process.env.TOWN_OPEN_TO_ALL;
};

test("開放前舊玩法一律照舊", () => {
  live(false);
  assert.equal(isReplacedCommand("挖礦"), false);
  assert.equal(isReplacedComponent("mine_again_1"), false);
  assert.equal(farmRotMs(3600000), 3600000);
  assert.equal(bossFloor(2), null);
  assert.equal(isRetiredShopType("mining_cd_ticket"), false);
});

test("開放後套用改版規則", () => {
  live(true);
  try {
    assert.equal(isReplacedCommand("挖礦"), true);
    assert.equal(isReplacedCommand("簽到"), false);
    assert.equal(isReplacedComponent("raid_enter_1_mine_1"), true);
    assert.equal(isReplacedComponent("mine_bag_1"), false);
    assert.equal(isReplacedComponent("sortie_1_go"), false);
    assert.equal(farmRotMs(3600000), 86400000);
    assert.equal(farmRotMs(100000000), 100000000);
    assert.deepEqual(bossFloor(5), { minParticipants: 2, minHp: 30000 });
    assert.equal(bossFloor(6), null);
    assert.equal(isRetiredShopType("mining_cd_ticket"), true);
    assert.equal(isRetiredShopType("mining_hp_potion_small"), false);
  } finally {
    live(false);
  }
});

test("系統收購每超過一段打九折，最低五折", () => {
  assert.equal(taperedAmount(0, 50000), 50000);
  assert.equal(taperedAmount(0, 60000), 59000);
  assert.equal(taperedAmount(50000, 50000), 45000);
  assert.equal(taperedAmount(250000, 100000), 50000);
  assert.equal(taperedAmount(1000000, 1000), 500);
});

test("釣魚冷卻類效果開鎮後改寫成水域收穫，開鎮前照舊", () => {
  const porridge = { type: "fish_haste", value: 0.15, label: "釣魚冷卻 -15%（90 分鐘，煤炭烤製）" };
  live(false);
  const banquetBefore = formatBanquetBuff("fishing_cooldown_pct", 10);
  assert.match(banquetBefore, /冷卻/);
  assert.equal(foodBuffLabel(porridge), porridge.label);
  live(true);
  try {
    assert.equal(formatBanquetBuff("fishing_cooldown_pct", 10), "水域出勤收穫 +10%");
    assert.equal(foodBuffLabel(porridge), "水域出勤收穫 +15%（90 分鐘，煤炭烤製）");
    assert.equal(isReplacedComponent("fish_bait_auto_1"), false);
  } finally {
    live(false);
  }
});
