import { test } from "node:test";
import assert from "node:assert/strict";
import { town } from "../../../config";
import { rollStep } from "./challengeRules";

test("越深風險越高、分數越多，且風險有上限", () => {
  const mid = () => 0.5;
  assert.ok(rollStep(3, mid).risk > rollStep(0, mid).risk);
  assert.ok(rollStep(3, mid).points > rollStep(0, mid).points);
  assert.equal(rollStep(100, () => 1).risk, town.challenge.riskMax);
});
