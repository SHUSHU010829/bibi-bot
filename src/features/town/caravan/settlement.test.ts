import { test } from "node:test";
import assert from "node:assert/strict";
import { feeOf, raidChance, resolveCaravan } from "./settlement";

const cargo = 50000;
const escorts = (n: number, constable = false) => Array.from({ length: n }, (_, i) => ({ userId: `e${i}`, constable }));
const raiders = (n: number) => Array.from({ length: n }, (_, i) => ({ userId: `r${i}` }));

/** 用固定擲骰算出成功與失敗兩種結果，再依機率加權 */
function ownerExpected(e: number, r: number): number {
  const spent = cargo + feeOf(cargo);
  const input = { cargo, escorts: escorts(e), raiders: raiders(r) };
  const chance = r ? raidChance(input) : e ? 0 : 0.1;
  const bad = resolveCaravan(input, () => 0).ownerGross - spent;
  const good = resolveCaravan(input, () => 0.999).ownerGross - spent;
  return Math.round(chance * bad + (1 - chance) * good);
}

test("貨主期望值符合提案的表", () => {
  assert.equal(ownerExpected(0, 0), -120);
  assert.equal(ownerExpected(0, 1), -6060);
  assert.equal(ownerExpected(1, 1), 1875);
  assert.equal(ownerExpected(2, 1), 4125);
  assert.equal(ownerExpected(1, 0), 7500);
  assert.equal(ownerExpected(2, 0), 7500);
});

test("劫匪期望值符合提案的表", () => {
  for (const [e, expected] of [[0, 5050], [1, 3500], [2, 1350]] as const) {
    const input = { cargo, escorts: escorts(e), raiders: raiders(1) };
    const chance = raidChance(input);
    const win = resolveCaravan(input, () => 0).raiderTake - 3000;
    assert.equal(Math.round(chance * win - (1 - chance) * 3000), expected);
  }
});

test("第二名劫匪加成、護衛降低劫成機率", () => {
  assert.equal(Math.round(raidChance({ escorts: escorts(0), raiders: raiders(2) }) * 100), 45);
  assert.equal(Math.round(raidChance({ escorts: escorts(2), raiders: raiders(1) }) * 100), 15);
});

test("劫成功時護衛沒有酬勞也拿不回押金", () => {
  const out = resolveCaravan({ cargo, escorts: escorts(2), raiders: raiders(2) }, () => 0);
  assert.equal(out.raided, true);
  assert.equal(out.escortPay, 0);
  assert.equal(out.escortShare, 0);
  assert.equal(out.raiderTake, (20000 + 6000) / 2 + 3000);
});

test("免押金的護衛被劫時沒有東西可以賠", () => {
  const out = resolveCaravan({ cargo, escorts: [{ userId: "e", constable: false, deposit: 0 }], raiders: raiders(1) }, () => 0);
  assert.equal(out.raiderTake, 20000 + 3000);
});
