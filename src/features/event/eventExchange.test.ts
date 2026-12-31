import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "discord.js";
import { gameTitles } from "../../config";
import * as eventEngine from "./eventEngine";
import * as service from "./eventExchangeService";
import { buildExchangeView, buildQtyModal } from "./eventExchangeView";
import { defaultProfile } from "../mining/miningProfile";

// 這裡測的是開鎮前的規則，不能到了開鎮時間就跟著變
process.env.TOWN_OPEN_AT = "never";

const at = (iso: string) => eventEngine.parseTime(iso) as number;
const ids = (iso: string) => eventEngine.getEventExchanges(at(iso)).map((x) => x.id);

test("雪晶石掉落 12/27 結束，兌換所開到 12/31 整天", () => {
  assert.deepEqual(ids("2026-12-23T23:59:59"), []);
  assert.equal(ids("2026-12-26T12:00:00").length, 5);
  assert.equal(ids("2026-12-31T23:59:59").length, 5);
  assert.deepEqual(ids("2027-01-01T00:00:00"), []);
  assert.equal(eventEngine.getEffectiveOreDefs(at("2026-12-28T00:00:00")).snow_crystal, undefined);
});

test("沒設 exchangeEndAt 的活動，兌換所跟著活動一起關", () => {
  assert.ok(ids("2026-10-08T23:59:59").length > 0);
  assert.deepEqual(ids("2026-10-09T00:00:00"), []);
});

test("每個兌換項目的成本與稱號都查得到中文定義、id 不重複", () => {
  const all = eventEngine.allEvents().flatMap((e) => e.exchange || []);
  assert.equal(new Set(all.map((x) => x.id)).size, all.length);
  for (const x of all) {
    assert.doesNotMatch(service.costOf(x as eventEngine.EventExchange).name, /未知/, x.id);
    if (x.reward.type === "title") {
      assert.ok((gameTitles.defs as Record<string, unknown>)[x.reward.titleId], x.id);
    }
  }
});

test("兌換從背包扣雪晶石、計次，並顯示中文面板", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: at("2026-12-29T12:00:00") });
  const profile = { ...defaultProfile("u", "g"), backpack: { snow_crystal: 7 } };
  const updates: { filter: Record<string, unknown>; update: { $inc: Record<string, number> } }[] = [];
  const client = {
    miningProfilesCollection: {
      findOne: async () => profile,
      findOneAndUpdate: async () => profile,
      updateOne: async (filter: never, update: never) => {
        updates.push({ filter, update });
        return { modifiedCount: 1 };
      },
    },
  } as unknown as Client;
  const who = { userId: "u", guildId: "g" };

  const { active, items } = await service.listExchanges(client, who);
  const text = JSON.stringify(buildExchangeView({ ownerId: "u", active, items }).components[0].toJSON());
  assert.ok(text.includes("雪晶石") && text.includes("Merry Christmas"));
  assert.ok(!text.includes("條）"));

  updates.length = 0;
  const ok = await service.redeem(client, { ...who, exchangeId: "xmas_cd_ticket", all: true });
  assert.ok(ok.ok && ok.times === 3);
  const deduct = updates.find((u) => u.update.$inc?.["backpack.snow_crystal"]);
  assert.ok(deduct);
  assert.equal(deduct.update.$inc["backpack.snow_crystal"], -6);
  assert.equal(deduct.update.$inc["event_exchange_counts.xmas_cd_ticket"], 3);
  assert.deepEqual(deduct.filter["backpack.snow_crystal"], { $gte: 6 });
  assert.ok(updates.some((u) => u.update.$inc?.cd_ticket_count === 9));

  const no = await service.redeem(client, { ...who, exchangeId: "xmas_title" });
  assert.ok(!no.ok && no.reason === "insufficient" && no.have === 7);

  updates.length = 0;
  const custom = await service.redeem(client, { ...who, exchangeId: "xmas_cd_ticket", count: 2 });
  assert.ok(custom.ok && custom.times === 2 && custom.costQty === 4);
  assert.equal(updates.find((u) => u.update.$inc?.["backpack.snow_crystal"])?.update.$inc["backpack.snow_crystal"], -4);

  updates.length = 0;
  const over = await service.redeem(client, { ...who, exchangeId: "xmas_cd_ticket", count: 4 });
  assert.ok(!over.ok && over.reason === "too_many" && over.max === 3 && over.remaining === 20);
  assert.equal(updates.length, 0, "超量不可扣東西");

  assert.ok(text.includes("自訂數量"));
  const modal = JSON.stringify(buildQtyModal("u", items[0]).toJSON());
  assert.ok(modal.includes("最多 3 份") && modal.includes("雪晶石"));
});

test("兌換面板元件數不超過 35，且篩選後每一項都看得到", async (t) => {
  const starts = eventEngine.allEvents().filter((e) => e.exchange?.length).map((e) => e.startAt as string);
  for (const start of starts) {
    t.mock.timers.reset();
    t.mock.timers.enable({ apis: ["Date"], now: at(start) + 1000 });
    const rich = new Proxy({}, { get: () => 999 }) as Record<string, number>;
    const profile = { ...defaultProfile("u", "g"), backpack: rich, fish_bag: rich };
    const client = {
      miningProfilesCollection: {
        findOne: async () => profile,
        findOneAndUpdate: async () => profile,
        updateOne: async () => ({}),
      },
    } as unknown as Client;
    const { active, items } = await service.listExchanges(client, { userId: "u", guildId: "g" });
    const seen = new Set<string>();
    for (const selectedFish of ["all", ...new Set(items.map((x) => x.costItem.key))]) {
      const json = JSON.stringify(
        buildExchangeView({ ownerId: "u", active, items, banner: "ok", selectedFish }).components[0].toJSON(),
      );
      assert.ok((json.match(/"type":(?:1|2|3|10|14|17)\b/g) || []).length <= 36, `${start} ${selectedFish}`);
      for (const x of items) if (json.includes(`_${x.id}"`)) seen.add(x.id);
    }
    assert.equal(seen.size, items.length, start);
  }
});
