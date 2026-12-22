import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "discord.js";
import { runScan } from "./triggerService";
import { stockSystem } from "../../config";

// 回歸測試：兩個 guild 的同一支股票價格不同，各自的停損 / 停利要用自己 guild 的報價判斷。
// 舊版把報價表 key 成 symbol，後掃到的 guild 會蓋掉前一個，前者的停損就永遠不會成交。

interface Doc {
  [key: string]: unknown;
}

function matches(doc: Doc, filter: Doc): boolean {
  for (const [k, v] of Object.entries(filter)) {
    if (k === "$or") {
      if (!(v as Doc[]).some((f) => matches(doc, f))) return false;
      continue;
    }
    const actual = doc[k];
    if (v && typeof v === "object" && !(v instanceof Date) && !Array.isArray(v)) {
      for (const [op, operand] of Object.entries(v as Doc)) {
        if (op === "$gt" && !((actual as number) > (operand as number))) return false;
        if (op === "$gte" && !((actual as number) >= (operand as number))) return false;
        if (op === "$ne" && actual === operand) return false;
        if (op === "$in" && !(operand as unknown[]).includes(actual)) return false;
        if (op === "$exists" && (actual !== undefined) !== operand) return false;
      }
    } else if (actual !== v) return false;
  }
  return true;
}

function fakeCollection(docs: Doc[] = []) {
  const chain = (rows: Doc[]) => {
    const api = {
      sort: () => api,
      limit: () => api,
      project: () => api,
      toArray: async () => rows.map((d) => ({ ...d })),
    };
    return api;
  };
  return {
    docs,
    findOne: async (f: Doc) => docs.find((d) => matches(d, f)) ?? null,
    find: (f: Doc) => chain(docs.filter((d) => matches(d, f))),
    insertOne: async (d: Doc) => {
      docs.push(d);
      return { insertedId: "x" };
    },
    updateOne: async (f: Doc, u: Doc) => {
      const hit = docs.find((d) => matches(d, f));
      if (!hit) return { matchedCount: 0, modifiedCount: 0 };
      Object.assign(hit, (u.$set as Doc) || {});
      return { matchedCount: 1, modifiedCount: 1 };
    },
    findOneAndUpdate: async (f: Doc, u: Doc, o: { upsert?: boolean } = {}) => {
      let hit = docs.find((d) => matches(d, f));
      if (!hit && o.upsert) {
        hit = { ...f };
        docs.push(hit);
      }
      if (!hit) return null;
      for (const [k, v] of Object.entries((u.$inc as Doc) || {})) {
        hit[k] = ((hit[k] as number) || 0) + (v as number);
      }
      Object.assign(hit, (u.$set as Doc) || {});
      return hit;
    },
    deleteOne: async (f: Doc) => {
      const i = docs.findIndex((d) => matches(d, f));
      if (i >= 0) docs.splice(i, 1);
      return { deletedCount: 1 };
    },
    countDocuments: async (f: Doc = {}) => docs.filter((d) => matches(d, f)).length,
    aggregate: () => ({ toArray: async () => [] as Doc[] }),
  };
}

test("停損 / 停利用的是該部位所屬 guild 的報價，不會被另一個 guild 的同代號蓋掉", async () => {
  const now = new Date();
  const markets = [
    { _id: "m1", guildId: "GA", symbol: "TSPP", name: "嗶積電", currentPrice: 300, openPrice: 300, floor: 100, enabled: true, listingStatus: "normal" },
    { _id: "m2", guildId: "GB", symbol: "TSPP", name: "嗶積電", currentPrice: 900, openPrice: 900, floor: 100, enabled: true, listingStatus: "normal" },
  ];
  const positions = [
    // GA 現價 300 已經跌破停損 400 → 應該成交
    { _id: "p1", userId: "U1", guildId: "GA", symbol: "TSPP", shares: 10, avgCost: 500, stopLoss: 400, takeProfit: null, updatedAt: new Date(now.getTime() - 3600_000) },
    // GB 現價 900 離停損 100 還很遠 → 不該動
    { _id: "p2", userId: "U2", guildId: "GB", symbol: "TSPP", shares: 10, avgCost: 500, stopLoss: 100, takeProfit: null, updatedAt: new Date(now.getTime() - 3600_000) },
  ];
  const transactions = fakeCollection([]);
  const dms: string[] = [];

  const client = {
    stockMarketCollection: fakeCollection(markets),
    userPortfolioCollection: fakeCollection(positions),
    stockTransactionsCollection: transactions,
    userCoinsCollection: fakeCollection([
      { userId: "U1", guildId: "GA", totalCoins: 10_000 },
      { userId: "U2", guildId: "GB", totalCoins: 10_000 },
    ]),
    coinTransactionsCollection: fakeCollection([]),
    stockTreasuryCollection: fakeCollection([]),
    guildClubMembersCollection: fakeCollection([]),
    guildsClubCollection: fakeCollection([]),
    users: { fetch: async (id: string) => ({ id, send: async () => dms.push(id) }) },
    channels: { fetch: async () => null },
  } as unknown as Client;

  // runScan 第一關是 isMarketOpen()，它讀的是系統時鐘：測試跑在台北時間 21:00 之後
  // 就會整筆跳過，scanned 變 0。這題要驗的是報價表的 key，不是交易時段，所以測試期間
  // 把時段放成全天。
  const openHour = stockSystem.marketOpenHour;
  const closeHour = stockSystem.marketCloseHour;
  stockSystem.marketOpenHour = 0;
  stockSystem.marketCloseHour = 24;
  let result;
  try {
    result = await runScan(client);
  } finally {
    stockSystem.marketOpenHour = openHour;
    stockSystem.marketCloseHour = closeHour;
  }

  assert.equal(result.scanned, 2);
  assert.equal(result.triggered, 1, "GA 的停損應該成交，GB 的不該動");

  const sells = (transactions.docs as Doc[]).filter((d) => d.side === "sell");
  assert.equal(sells.length, 1);
  assert.equal(sells[0].guildId, "GA");
  assert.equal(sells[0].price, 300, "成交價要是 GA 自己的 300，不是 GB 的 900");

  // GA 的部位整筆出清，GB 的原封不動
  assert.deepEqual(
    (positions as Doc[]).map((p) => p.guildId),
    ["GB"],
  );
  assert.deepEqual(dms, ["U1"]);
});
