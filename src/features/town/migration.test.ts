import { test } from "node:test";
import assert from "node:assert/strict";
import { planItems } from "./migration";

test("券和藥水折逼幣，通行證換補給", () => {
  const plan = planItems({ cd_ticket_count: 2, stamina_potion_count: 1, stamina_potion_large_count: 1, batch_pass_count: 4 }, 3);
  assert.equal(plan.refundCoins, 2 * 150 + 600 + 1800);
  assert.equal(plan.supplies, 3 * 5 + 2);
});

test("買過的張數不會超過手上剩的", () => {
  assert.equal(planItems({ batch_pass_count: 1 }, 5).supplies, 5);
});
