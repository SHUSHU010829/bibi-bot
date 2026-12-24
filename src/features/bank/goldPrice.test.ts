import { test } from "node:test";
import assert from "node:assert/strict";
import { DateTime } from "luxon";
import goldService = require("./goldService");

// 調整 bank.gold 的波動範圍或價差時，這個條件必須維持成立
test("黃金報價：兩年內任一天的賣出價都不高於任一天的買進價", () => {
  const start = DateTime.fromISO("2026-01-01");
  const quotes = Array.from({ length: 730 }, (_, i) =>
    goldService.quoteFor(goldService.spotPrice(start.plus({ days: i }).toFormat("yyyyMMdd"))),
  );
  const highestSell = Math.max(...quotes.map((q) => q.sell));
  const lowestBuy = Math.min(...quotes.map((q) => q.buy));
  assert.ok(highestSell <= lowestBuy, `最高賣出價 ${highestSell} 高於最低買進價 ${lowestBuy}`);
});
