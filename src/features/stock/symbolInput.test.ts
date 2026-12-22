import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "discord.js";
import { resolveSymbol, cleanupInput } from "./symbolInput";

// CLAUDE.md UX #10：autocomplete 的 name 與 value 不同時，玩家一定會把顯示的整行字串
// 貼回欄位。這支測試鎖的就是「貼整行 / 只貼中文名 / 大小寫 / 全形」都要還原成代號。

const STOCKS = [
  { _id: "1", guildId: "G1", symbol: "TSPP", name: "嗶積電", currentPrice: 500, enabled: true },
  { _id: "2", guildId: "G1", symbol: "UPPI", name: "統嘩超商", currentPrice: 120, enabled: true },
  { _id: "3", guildId: "G1", symbol: "MEME", name: "迷因控股", currentPrice: 21, enabled: true, listingStatus: "warning" },
  { _id: "4", guildId: "G1", symbol: "DEAD", name: "倒閉企業", currentPrice: 15, enabled: false },
  { _id: "5", guildId: "G1", symbol: "CBPP", name: "嗶特控股", currentPrice: 88, enabled: true },
];

function fakeClient(): Client {
  return {
    stockMarketCollection: {
      find: () => ({
        sort: () => ({ toArray: async () => STOCKS.map((s) => ({ ...s })) }),
      }),
    },
  } as unknown as Client;
}

const resolved = async (raw: unknown) => {
  const r = await resolveSymbol(fakeClient(), "G1", raw);
  if (r.ok !== true) throw new Error(`期待命中但失敗了：${JSON.stringify(r)}`);
  return r;
};

const failed = async (raw: unknown) => {
  const r = await resolveSymbol(fakeClient(), "G1", raw);
  if (r.ok === true) throw new Error(`期待失敗但命中了：${JSON.stringify(r)}`);
  return r;
};

test("cleanupInput：剝掉選單尾巴、標點與全形", () => {
  assert.equal(cleanupInput("TSPP 嗶積電｜持有 100 股"), "TSPP 嗶積電");
  assert.equal(cleanupInput("UPPI 統嘩超商｜⚠️ 下市整理中"), "UPPI 統嘩超商");
  assert.equal(cleanupInput("DEAD 倒閉企業｜已下市"), "DEAD 倒閉企業");
  assert.equal(cleanupInput("`TSPP`"), "TSPP");
  // 名字裡的「股」要留著：剝掉的是「100 股」這種數量尾巴，不是單獨的「股」字
  assert.equal(cleanupInput("「迷因控股」"), "迷因控股");
  assert.equal(cleanupInput("CBPP 嗶特控股｜持有 50 股"), "CBPP 嗶特控股");
  assert.equal(cleanupInput("ＴＳＰＰ"), "TSPP");
  assert.equal(cleanupInput(null), "");
  assert.equal(cleanupInput("   "), "");
});

test("貼上下拉選單的整行字串，和直接點選是一樣的結果", async () => {
  for (const raw of [
    "TSPP",
    "tspp",
    "ＴＳＰＰ",
    "嗶積電",
    "TSPP 嗶積電",
    "TSPP 嗶積電｜持有 100 股",
    "`TSPP` 嗶積電",
  ]) {
    assert.equal((await resolved(raw)).symbol, "TSPP", raw);
  }
  assert.equal((await resolved("UPPI 統嘩超商｜⚠️ 下市整理中")).symbol, "UPPI");
  // 中文名本身帶「股」：貼整行、只貼名字都要精準命中，不靠 startsWith 低分 fallback
  for (const raw of ["嗶特控股", "CBPP 嗶特控股", "CBPP 嗶特控股｜持有 50 股"]) {
    assert.equal((await resolved(raw)).symbol, "CBPP", raw);
  }
  // 已下市的舊股也要查得到，才能回「這支已下市」而不是「找不到」
  assert.equal((await resolved("DEAD 倒閉企業｜已下市")).symbol, "DEAD");
});

test("解析失敗時帶著現役清單回去，錯誤訊息才列得出可選項目", async () => {
  const empty = await failed("   ");
  assert.equal(empty.reason, "empty");
  assert.deepEqual(
    empty.listed.map((s) => s.symbol),
    ["TSPP", "UPPI", "MEME", "CBPP"],
  );

  const miss = await failed("ZZZZ");
  assert.equal(miss.reason, "not_found");
  assert.equal(miss.input, "ZZZZ");
  // 已下市的 DEAD 不列進去（玩家選不到），但上面那組測試證明它仍解析得到
  assert.deepEqual(
    miss.listed.map((s) => s.symbol),
    ["TSPP", "UPPI", "MEME", "CBPP"],
  );
});
