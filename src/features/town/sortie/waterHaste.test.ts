import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "discord.js";
import { formatBanquetBuff, formatBuildingBuff, formatWorldEventBuff } from "../../buff/buffLabels";
import { foodBuffLabel } from "../../fishing/cookService";
import { descriptionOf } from "../../worldEvent/worldEventService";
import { isReplacedComponent } from "../cutover";
import { waterHasteBonus } from "./gather";

// 設定檔裡的開鎮時間一到，「開鎮前」的測試不能跟著變
process.env.TOWN_OPEN_AT = "never";

const live = (on: boolean) => {
  if (on) process.env.TOWN_OPEN_TO_ALL = "true";
  else delete process.env.TOWN_OPEN_TO_ALL;
};

const HOUR = 60 * 60 * 1000;
const actor = { userId: "u", guildId: "g" };

function fakeClient(foodBuffs: unknown[], banquetEndsAt: number): Client {
  const profile = { userId: "u", guildId: "g", active_food_buffs: foodBuffs };
  return {
    miningProfilesCollection: {
      findOne: async () => profile,
      findOneAndUpdate: async () => profile,
      updateOne: async () => ({}),
    },
    guildClubMembersCollection: { findOne: async () => ({ guild_club_id: "c" }) },
    guildsClubCollection: {
      findOne: async () => ({
        guild_club_id: "c",
        level: 1,
        buildings: { harbor: 3 },
        active_banquet: { buffs: [{ type: "fishing_cooldown_pct", value: 10 }], expires_at: banquetEndsAt },
      }),
    },
  } as unknown as Client;
}

test("順風魚粥與深海盛宴換成水域收穫加成，漁港建築不重複計入", async () => {
  const buff = { type: "fish_haste", value: 0.15, expires_at: Date.now() + HOUR };
  const bonus = await waterHasteBonus(fakeClient([buff], Date.now() + HOUR), actor);
  assert.equal(Math.round(bonus * 100), 25);
});

test("料理與宴會過期就沒有加成", async () => {
  const buff = { type: "fish_haste", value: 0.15, expires_at: Date.now() - 1 };
  assert.equal(await waterHasteBonus(fakeClient([buff], Date.now() - 1), actor), 0);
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

test("公會建築與世界事件的冷卻加成，開鎮後顯示實際效果", () => {
  const current = { event_id: "ocean_current", description: "全服釣魚冷卻縮短。" };
  live(false);
  assert.equal(formatBuildingBuff("mining_cooldown_pct", 15, 3), "挖礦冷卻 -15%");
  assert.equal(formatWorldEventBuff("fishing_cooldown_pct", 20), "釣魚冷卻 -20%");
  assert.equal(descriptionOf(current), current.description);
  live(true);
  try {
    assert.equal(formatBuildingBuff("mining_cooldown_pct", 15, 3), "礦坑出勤收穫 +10%");
    assert.equal(formatBuildingBuff("fishing_cooldown_pct", 5, 1), "水域出勤收穫 +3%");
    assert.equal(formatBuildingBuff("crit_rate_pct", 5, 1), "暴擊率 +5%");
    assert.equal(formatWorldEventBuff("fishing_cooldown_pct", 20), "水域出勤風險降一級");
    assert.doesNotMatch(descriptionOf(current), /冷卻/);
  } finally {
    live(false);
  }
});
