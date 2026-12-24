import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "discord.js";
import { gameTitles } from "../../config";
import * as eventEngine from "./eventEngine";
import * as service from "./eventExchangeService";
import { buildExchangeView } from "./eventExchangeView";
import { defaultProfile } from "../mining/miningProfile";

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
});
