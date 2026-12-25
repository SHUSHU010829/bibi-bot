import { test } from "node:test";
import assert from "node:assert/strict";
import { previewSurrender } from "./theftService";
import { surrenderConfirmContainer } from "./theftView";

const HOUR = 3600000;

// 只有讀取用的集合：試算若動到錢包或通緝狀態就會丟錯
function client(wanted: object | null, balance: number, lifetimeStolen: number) {
  return {
    wantedListCollection: { findOne: async () => wanted },
    theftProfilesCollection: {
      findOneAndUpdate: async () => ({ lifetime_stolen: lifetimeStolen, surrender_history: [], notoriety: 0 }),
    },
    userCoinsCollection: { findOne: async () => ({ balance, totalCoins: balance }) },
  } as never;
}

const who = { guildId: "g", userId: "u" };
const wanted = { bounty: 10000, escape_count: 1, wanted_at: new Date(Date.now() - HOUR), notoriety_at: 0 };
const textOf = (quote: Parameters<typeof surrenderConfirmContainer>[0]) =>
  JSON.stringify(surrenderConfirmContainer(quote).toJSON());

test("自首確認：歷史贓款多的人會看到錢包要再被扣多少", async () => {
  const quote = await previewSurrender(client(wanted, 200000, 1000000), who);
  assert.ok(quote.ok);
  assert.equal(quote.bail, 56000);
  assert.equal(quote.refunded, -46000);
  assert.match(textOf(quote), /再被扣\*\* \*\*46,000\*\*/);
});

test("自首確認：沒有歷史贓款就顯示拿回多少", async () => {
  const quote = await previewSurrender(client(wanted, 200000, 0), who);
  assert.ok(quote.ok);
  assert.equal(quote.refunded, 4000);
  assert.match(textOf(quote), /會拿回 \*\*4,000\*\*/);
});

test("不能自首的人在確認前就擋下", async () => {
  const reason = async (doc: object | null) => {
    const r = await previewSurrender(client(doc, 0, 0), who);
    return r.ok ? "ok" : r.reason;
  };
  assert.equal(await reason(null), "not_wanted");
  assert.equal(await reason({ ...wanted, funded_by: "x" }), "bounty_no_surrender");
  assert.equal(await reason({ ...wanted, escape_count: 0 }), "surrender_needs_hunt");
  assert.equal(await reason({ ...wanted, wanted_at: new Date() }), "surrender_locked");
});

test("錢不夠時追繳金額不會顯示得比保釋金還多", async () => {
  const quote = await previewSurrender(client(wanted, 0, 1000000), who);
  assert.ok(quote.ok);
  assert.equal(quote.bail, 10000);
  assert.equal(quote.disgorge, 10000);
});
