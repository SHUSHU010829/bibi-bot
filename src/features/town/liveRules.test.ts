import { test } from "node:test";
import assert from "node:assert/strict";
import { town } from "../../config";
import { badOpenAtSetting, isTownLive, townOpenAt } from "./access";
import { isReplacedCommand, isReplacedComponent } from "./cutover";
import { bossFloor, farmRotMs, isRetiredShopType } from "./liveRules";
import { taperedAmount } from "./sellTaper";

// 設定檔裡的開鎮時間一到，「開放前」的測試不能跟著變
process.env.TOWN_OPEN_AT = "never";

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

test("到了開鎮時間自動開放，差一秒都還沒開", (t) => {
  delete process.env.TOWN_OPEN_AT;
  try {
    const at = townOpenAt();
    assert.equal(at, Date.UTC(2027, 0, 8, 4, 0, 0), "台灣時間 2027/1/8 12:00");
    assert.equal(town.openToAll, false);
    t.mock.timers.enable({ apis: ["Date"], now: at! - 1000 });
    assert.equal(isTownLive(), false);
    assert.equal(isReplacedCommand("挖礦"), false);
    t.mock.timers.setTime(at!);
    assert.equal(isTownLive(), true);
    assert.equal(isReplacedCommand("挖礦"), true);
  } finally {
    process.env.TOWN_OPEN_AT = "never";
  }
});

test("TOWN_OPEN_AT 可以延後或取消自動開鎮", () => {
  process.env.TOWN_OPEN_AT = "2020-01-01T00:00:00+08:00";
  assert.equal(isTownLive(), true);
  process.env.TOWN_OPEN_AT = "never";
  assert.equal(isTownLive(), false);
});

test("開鎮時間少時區或寫法不對就不開，而且講得出來", () => {
  try {
    for (const bad of ["2027-01-15 12:00", "1/15 12:00", "2027-1-15T12:00:00+08:00", "2027-01-15T12:00:00", "2027-02-30T12:00:00+08:00", "2020"]) {
      process.env.TOWN_OPEN_AT = bad;
      assert.equal(townOpenAt(), null, bad);
      assert.equal(isTownLive(), false, bad);
      assert.equal(badOpenAtSetting(), bad);
    }
    process.env.TOWN_OPEN_AT = "2027-01-15T12:00+08:00";
    assert.equal(townOpenAt(), Date.UTC(2027, 0, 15, 4));
    assert.equal(badOpenAtSetting(), null);
  } finally {
    process.env.TOWN_OPEN_AT = "never";
  }
  assert.equal(badOpenAtSetting(), null);
});
