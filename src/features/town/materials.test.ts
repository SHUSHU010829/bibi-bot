import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "discord.js";
import { DateTime } from "luxon";
import { dungeon, mining, treasureMap } from "../../config";
import type { ExpeditionDoc, WorldEventDoc } from "../../types/db";
import { netEffectText } from "../fishing/fishingNet";
import * as trapTiers from "../farm/trapTiers";
import { openGardenIfDue } from "../worldEvent/worldEventService";
import { canAttachMap } from "./expedition/expeditionService";

process.env.TOWN_OPEN_AT = "never";
const live = (on: boolean) => {
  if (on) process.env.TOWN_OPEN_TO_ALL = "true";
  else delete process.env.TOWN_OPEN_TO_ALL;
};

interface Loot { id: string; kind: string; weight: number; ore?: string; qty?: number; minCoins?: number; maxCoins?: number }

test("三個地下城主題偏重不同掉落，但每次掉落的總價值相差在 3% 內", () => {
  const loot = dungeon.loot as unknown as Loot[];
  const prices = mining.ores as unknown as Record<string, { price: number }>;
  const valueOf = (l: Loot) =>
    l.kind === "ore" ? prices[l.ore!].price * (l.qty ?? 1) : l.kind === "coins" ? (l.minCoins! + l.maxCoins!) / 2 : 0;
  const average = (mult: Record<string, number>) => {
    let weights = 0;
    let value = 0;
    for (const l of loot) {
      if (l.kind === "cd_ticket") continue;
      const w = l.weight * (mult[l.id] ?? 1);
      weights += w;
      value += w * valueOf(l);
    }
    return value / weights;
  };
  const base = average({});
  const ids = new Set(loot.map((l) => l.id));
  for (const theme of dungeon.themes as unknown as { id: string; lootMult: Record<string, number>; lootHint: string }[]) {
    assert.ok(theme.lootHint, theme.id);
    assert.ok(Object.keys(theme.lootMult).every((k) => ids.has(k)), theme.id);
    const ratio = average(theme.lootMult) / base;
    assert.ok(Math.abs(ratio - 1) < 0.03, `${theme.id} ${ratio}`);
  }
});

test("單人開藏寶圖平均 600 到 1,000 幣", () => {
  const events = treasureMap.events as unknown as { weight: number; effect: Record<string, number | string> }[];
  const total = events.reduce((s, e) => s + e.weight, 0);
  const coins = events.reduce((s, e) => {
    const lo = Number(e.effect.min ?? e.effect.winCoinsMin ?? 0);
    const hi = Number(e.effect.max ?? e.effect.winCoinsMax ?? 0);
    return s + (e.weight * (lo + hi)) / 2;
  }, 0);
  assert.ok(coins / total >= 600 && coins / total <= 1000, String(coins / total));
});

test("撈網說明隨開鎮切換", () => {
  live(false);
  assert.match(netEffectText(), /成功率/);
  live(true);
  assert.match(netEffectText(), /20% 機率多 1 條/);
  live(false);
});

test("陷阱預設自動使用，高級一半、簡易四分之一", () => {
  assert.equal(trapTiers.isAutoOn({}), true);
  assert.equal(trapTiers.isAutoOn({ farm_trap_off: true }), false);
  assert.equal(trapTiers.trapTier("advanced").rewardPct, 0.5);
  assert.equal(trapTiers.trapTier("basic").rewardPct, 0.25);
});

test("藏寶圖只有隊長能附，第二棒開打後就不行", () => {
  const doc = { leaderId: "a", status: "open", legs: [], conditions: ["calm", "calm", "calm"] } as unknown as ExpeditionDoc;
  assert.equal(canAttachMap(doc, "a"), true);
  assert.equal(canAttachMap(doc, "b"), false);
  assert.equal(canAttachMap({ ...doc, map_by: "a" }, "a"), false);
  assert.equal(canAttachMap({ ...doc, legs: [{}, {}] as ExpeditionDoc["legs"] }, "a"), false);
  assert.equal(canAttachMap({ ...doc, conditions: ["calm", "treasure", "calm"] }, "a"), false);
});

test("花圃每週五 20:00 開 48 小時，一週一次，太晚就等下週", async () => {
  const docs: WorldEventDoc[] = [];
  const client = {
    worldEventsCollection: {
      findOne: async (q: { event_db_id: string }) => docs.find((d) => d.event_db_id === q.event_db_id) ?? null,
      find: () => ({ sort: () => ({ toArray: async () => [] }) }),
      insertOne: async (d: WorldEventDoc) => docs.push(d),
    },
  } as unknown as Client;
  const at = (iso: string) => DateTime.fromISO(iso, { zone: "Asia/Taipei" }) as DateTime<true>;

  live(false);
  assert.equal(await openGardenIfDue(client, at("2027-01-15T20:01")), null);
  live(true);
  try {
    assert.equal(await openGardenIfDue(client, at("2027-01-15T19:59")), null);
    assert.equal(await openGardenIfDue(client, at("2027-01-17T19:00")), null);
    const opened = await openGardenIfDue(client, at("2027-01-15T20:01"));
    assert.equal(opened?.ends_at.toISOString(), at("2027-01-17T20:00").toUTC().toISO());
    assert.equal(await openGardenIfDue(client, at("2027-01-16T02:00")), null);
    assert.ok(await openGardenIfDue(client, at("2027-01-22T20:00")));
    assert.equal(docs.length, 2);
  } finally {
    live(false);
  }
});
