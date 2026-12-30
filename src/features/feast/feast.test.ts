import { test } from "node:test";
import assert from "node:assert/strict";
import { feast, gameTitles } from "../../config";
import type { FeastDoc } from "../../types/db";
import * as gameTitleService from "../gameTitles/gameTitleService";
import { isFeastLive } from "./access";
import { cleanTableName, dishesOf, tierOf, tiers, unlockedDishes, upgradeOf } from "./feastService";
import { buildPanel, buildTable } from "./feastView";

// 這裡測的是開張前的樣子，不能到了開張時間就跟著變
process.env.FEAST_OPEN_AT = "never";

const doc = (tier: string, seats: number): FeastDoc => ({
  feast_id: "0123456789abcdef01234567",
  guildId: "100000000000000000",
  channelId: "100000000000000001",
  messageId: "100000000000000002",
  tier,
  table_name: null,
  sponsors: [{ userId: "100000000000000003", amount: 1 }],
  seats: Array.from({ length: seats }, (_, i) => ({ userId: String(200000000000000000n + BigInt(i)), day: "2027-02-26" })),
  served: {},
  status: "open",
  created_at: new Date(),
  closes_at: new Date(Date.now() + 60_000),
});
const count = (node: any): number =>
  1 + (node.components || []).reduce((sum: number, c: any) => sum + count(c), 0);
const chars = (node: any): number =>
  (node.content?.length || 0) + (node.components || []).reduce((sum: number, c: any) => sum + chars(c), 0);

test("沒有排開張時間就不開，稱號也不會先出現在清單", () => {
  assert.equal(isFeastLive(), false);
  assert.ok(!gameTitleService.order().includes("feast_host"));
});

test("每一檔的菜都坐得到，稱號都有定義", () => {
  for (const tier of tiers) {
    assert.equal(dishesOf(tier).length, tier.dishes.length);
    for (const dish of dishesOf(tier)) {
      assert.ok(tier.seats === null || dish.need <= tier.seats, `${tier.name} 坐不到 ${dish.label}`);
      if (dish.title) assert.ok(dish.title.id in gameTitles.defs);
    }
    if (tier.hostTitle) assert.ok(tier.hostTitle.id in gameTitles.defs);
  }
});

test("坐滿指定人數才上菜，而且只上那一檔有的菜", () => {
  const ids = (tier: string, seats: number) => unlockedDishes(doc(tier, seats)).map((d) => d.id);
  assert.deepEqual(ids("snack", 4), []);
  assert.deepEqual(ids("snack", 10), ["xp"]);
  assert.deepEqual(ids("banquet", 10), ["xp", "potion"]);
  assert.deepEqual(ids("grand", 15), ["xp", "potion", "title"]);
});

test("加菜只能從小菜升辦桌，補的是差價", () => {
  const next = upgradeOf(doc("snack", 0));
  assert.equal(next?.tier.id, "banquet");
  assert.equal(next?.cost, tierOf("banquet")!.price - tierOf("snack")!.price);
  assert.equal(upgradeOf(doc("banquet", 0)), null);
  assert.equal(upgradeOf(doc("grand", 0)), null);
});

test("桌名不能標記人、不能貼連結", () => {
  assert.equal(cleanTableName("  <@123>  **阿嬤** 大壽 "), "123 阿嬤 大壽");
  assert.doesNotMatch(cleanTableName("[x](https://a.b/c)"), /[[\]():/]/);
  assert.ok(cleanTableName("長".repeat(99)).length <= feast.tableNameMaxLength);
});

test("面板與公告都在 Discord 上限內", () => {
  const open = Array.from({ length: 5 }, () => doc("grand", 300));
  const board = Array.from({ length: 5 }, (_, i) => ({ userId: `20000000000000000${i}`, amount: 1_000_000 }));
  const views = [
    buildPanel("1", { open, board, busyUntil: { snack: Date.now() + 1 }, balance: 0 }),
    buildTable(doc("grand", 300)),
    buildTable(doc("snack", 0)),
  ].map((v) => v.toJSON());
  for (const v of views) {
    assert.ok(count(v) <= 35);
    assert.ok(chars(v) <= 4000, `${chars(v)} 字`);
  }
});
