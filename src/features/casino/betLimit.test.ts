import { test } from "node:test";
import assert from "node:assert/strict";
import { maxBet, overLimitReason, parseCasinoBet } from "./betLimit";

const RICH = 50_000_000;

test("賭場上限：剛好到上限可以下，多 1 就拒絕", () => {
  const max = maxBet();
  assert.deepEqual(parseCasinoBet(String(max), RICH), { ok: true, amount: max, mode: "exact" });
  assert.equal(parseCasinoBet(String(max + 1), RICH).ok, false);
  assert.equal(parseCasinoBet("2m", RICH).ok, false);
  assert.equal(overLimitReason(max), null);
  assert.ok(overLimitReason(max + 1));
});

test("賭場上限：梭哈與百分比降到上限，餘額較少時照原本換算", () => {
  const max = maxBet();
  assert.deepEqual(parseCasinoBet("all", RICH), { ok: true, amount: max, mode: "all" });
  assert.deepEqual(parseCasinoBet("50%", RICH), { ok: true, amount: max, mode: "percent" });
  assert.deepEqual(parseCasinoBet("all", 1234), { ok: true, amount: 1234, mode: "all" });
});
