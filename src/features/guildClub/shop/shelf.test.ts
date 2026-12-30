import "../../../testing/homeGuild";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as config from "../../../config";
import { buildInfoContainer } from "../guildClubView";
import { guildShopOpenAt, isGuildShopLive, nextRotation, shelfOf, shopWeek } from "./shelf";
import { buildShop } from "./guildShopView";
import type { ShopState } from "./guildShopService";

const WEEK = 7 * 24 * 60 * 60 * 1000;
const START = Date.parse("2027-01-29T12:00:00+08:00");
const club = (id: string) => ({ guild_club_id: id, guildId: config.serverId });

const count = (node: any): number =>
  1 + (node.components || []).reduce((sum: number, c: any) => sum + count(c), 0);

test("開張時間看得懂，沒排時間就不開", () => {
  assert.notEqual(guildShopOpenAt(), null);
  process.env.GUILD_SHOP_OPEN_AT = "never";
  try {
    assert.equal(isGuildShopLive(), false);
  } finally {
    delete process.env.GUILD_SHOP_OPEN_AT;
  }
});

test("每週三樣、恰好一樣公會限定，同一週內不變", () => {
  for (let week = 0; week < 60; week++) {
    const now = START + week * WEEK;
    const shelf = shelfOf(club("gc_a"), now);
    assert.equal(shelf.length, 3);
    assert.equal(shelf.filter((o) => o.exclusive).length, 1);
    assert.equal(new Set(shelf.map((o) => o.id)).size, 3);
    assert.deepEqual(shelf, shelfOf(club("gc_a"), now + 2 * 24 * 60 * 60 * 1000));
  }
});

test("一般商品三週輪完一圈，跨年也不亂", () => {
  const seen = [0, 1, 2].flatMap((w) =>
    shelfOf(club("gc_b"), Date.parse("2026-12-21T12:00:00+08:00") + w * WEEK).filter((o) => !o.exclusive).map((o) => o.id),
  );
  assert.equal(new Set(seen).size, 6);
});

test("換貨時間是台北時間週一零點", () => {
  const next = nextRotation(START);
  assert.equal(next, Date.parse("2027-02-01T00:00:00+08:00"));
  assert.notEqual(shopWeek(next - 1), shopWeek(next));
});

test("成員價都比原價低，能賣回的商品賣不出價差", () => {
  for (let week = 0; week < 60; week++) {
    for (const { price, listPrice, item } of shelfOf(club("gc_c"), START + week * WEEK)) {
      assert.ok(price < listPrice, item.name);
      assert.ok((item.sellPrice || 0) < price, `${item.name} 可以套利`);
      assert.doesNotMatch(item.name + item.description, /[a-z]+_[a-z]+/);
    }
  }
});

test("商店面板與加了入口的會長面板都在 Discord 元件上限內", () => {
  const doc = { ...club("gc_d"), name: "測試", treasury_current: 0, level: 5, max_members: 30, leader_id: "1", description: "x" };
  const state = {
    club: doc,
    eligibleAt: START,
    rows: shelfOf(doc, START).map((offer) => ({ offer, bought: 0, stocked: false, treasuryCost: 20180 })),
  } as unknown as ShopState;
  assert.ok(count(buildShop("1", state).toJSON()) <= 35);

  process.env.GUILD_SHOP_OPEN_AT = "2020-01-01T00:00:00+08:00";
  try {
    for (const level of [1, 2, 3, 4, 5]) {
      const info = buildInfoContainer({
        viewerId: "1",
        club: {
          ...doc,
          level,
          treasury_locked: 5000,
          locked_entries: [{ amount: 5000, unlocksAt: new Date(START), source: "quest" }],
        } as never,
        members: [{ userId: "1", role: "leader" }] as never,
        isMember: true,
        isLeader: true,
        pendingApplicationCount: 2,
        warehouseSummary: null,
        warehouseInventory: [],
        guild: null,
      }).toJSON();
      assert.ok(JSON.stringify(info).includes("gshop_1_open"));
      // 倉庫摘要另外再加 2 個元件
      assert.ok(count(info) + 2 <= 40, `${level} 級 ${count(info)} 個元件`);
    }
  } finally {
    delete process.env.GUILD_SHOP_OPEN_AT;
  }
});
