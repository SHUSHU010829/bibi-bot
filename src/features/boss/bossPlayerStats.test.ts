import { test } from "node:test";
import assert from "node:assert/strict";
import { potentialDamage } from "./bossPlayerStats";

const base = { damage: 4000, hits: 4, counters: 0, attackLimit: 8, killed: true };

test("potentialDamage：體力夠砍完剩下的刀就全額補上", () => {
  assert.equal(potentialDamage({ ...base, stamina: 8 }, 0.5), 8000);
});

test("potentialDamage：體力只夠幾刀就只補幾刀", () => {
  assert.equal(potentialDamage({ ...base, stamina: 3 }, 0.5), 7000);
});

test("potentialDamage：體力見底或查不到時，不低於打折的下限", () => {
  assert.equal(potentialDamage({ ...base, stamina: 0 }, 0.5), 6000);
  assert.equal(potentialDamage(base, 0.5), 6000);
});

test("potentialDamage：被反擊每次多耗 2 點體力", () => {
  assert.equal(potentialDamage({ ...base, counters: 2, stamina: 6 }, 0.5), 7000);
});

test("potentialDamage：魔王逃走或沒命中過就是實際傷害", () => {
  assert.equal(potentialDamage({ ...base, killed: false, stamina: 8 }, 0.5), 4000);
  assert.equal(potentialDamage({ ...base, damage: 0, hits: 0, stamina: 8 }, 0.5), 0);
});

test("potentialDamage：刀數已砍滿就不再補", () => {
  assert.equal(potentialDamage({ ...base, hits: 8, stamina: 8 }, 0.5), 4000);
});
