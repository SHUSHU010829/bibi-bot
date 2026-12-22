import { test } from "node:test";
import assert from "node:assert/strict";
import parseBetAmount = require("./parseBetAmount");

// 條件寫 `r.ok === true` 而不是 `r.ok`：`strictNullChecks` 還沒打開前，用真假值窄化
// discriminated union 只窄得掉「成功支」，要讀失敗支的 reason 一定要用 === / !== 比較
// （見 docs/TYPESCRIPT_MIGRATION_PLAN.md §4.4）。
const ok = (raw: unknown, balance: number) => {
  const r = parseBetAmount(raw, balance);
  if (r.ok !== true) throw new Error(`期待成功但失敗了：${JSON.stringify(r)}`);
  return r;
};

const fail = (raw: unknown, balance: number) => {
  const r = parseBetAmount(raw, balance);
  if (r.ok === true) throw new Error(`期待失敗但成功了：${JSON.stringify(r)}`);
  return r;
};

test("數字輸入：正數取整，0 與負數拒絕", () => {
  assert.deepEqual(ok(100, 1000), { ok: true, amount: 100, mode: "exact" });
  assert.equal(ok(99.9, 1000).amount, 99);
  assert.equal(fail(0, 1000).reason, "金額需為正數");
  assert.equal(fail(-5, 1000).reason, "金額需為正數");
  assert.equal(fail(NaN, 1000).reason, "金額需為正數");
  assert.equal(fail(Infinity, 1000).reason, "金額需為正數");
});

test("非字串非數字 / 空字串：要求重新輸入", () => {
  assert.equal(fail(null, 1000).reason, "請輸入下注金額");
  assert.equal(fail(undefined, 1000).reason, "請輸入下注金額");
  assert.equal(fail({}, 1000).reason, "請輸入下注金額");
  assert.equal(fail("", 1000).reason, "請輸入下注金額");
  assert.equal(fail("   ", 1000).reason, "請輸入下注金額");
});

test("全押：中英文關鍵字都吃，餘額 0 時拒絕", () => {
  for (const kw of ["all", "ALL", "All", "all-in", "ALLIN", "梭哈", "全押", "全部"]) {
    const r = ok(kw, 1234.7);
    assert.equal(r.mode, "all", kw);
    assert.equal(r.amount, 1234, kw);
  }
  assert.equal(fail("all", 0).reason, "餘額不足，無法全押");
  assert.equal(fail("梭哈", -1).reason, "餘額不足，無法全押");
});

test("百分比：半形與全形 % 都吃，無條件捨去", () => {
  assert.deepEqual(ok("10%", 1000), { ok: true, amount: 100, mode: "percent" });
  assert.equal(ok("10％", 1000).amount, 100);
  assert.equal(ok("100%", 999).amount, 999);
  assert.equal(ok("33%", 100).amount, 33);
  assert.equal(ok("12.5%", 1000).amount, 125);
});

test("百分比：超出 1~100 或換算後為 0 要擋下來", () => {
  assert.equal(fail("0%", 1000).reason, "百分比需介於 1% ~ 100%");
  assert.equal(fail("101%", 1000).reason, "百分比需介於 1% ~ 100%");
  assert.equal(fail("50%", 0).reason, "餘額不足");
  // 餘額 1 的 10% 捨去後是 0，不能讓玩家下注 0
  assert.equal(fail("10%", 1).reason, "百分比換算後金額為 0");
});

test("千 / 百萬倍字尾：大小寫都吃", () => {
  assert.deepEqual(ok("1.5k", 0), { ok: true, amount: 1500, mode: "suffix" });
  assert.equal(ok("2K", 0).amount, 2000);
  assert.equal(ok("2m", 0).amount, 2_000_000);
  assert.equal(ok("0.5M", 0).amount, 500_000);
  // 字尾模式不看餘額（餘額檢查交給呼叫端的扣款流程）
  assert.equal(ok("1k", 0).amount, 1000);
});

test("看不懂的格式：回傳可以直接給玩家看的提示", () => {
  for (const bad of ["abc", "1.5kk", "10%%", "一百", "1,000", "--5", "1e5"]) {
    assert.equal(
      fail(bad, 1000).reason,
      "看不懂的金額格式（可用 100、1.5k、10%、all）",
      bad
    );
  }
});
