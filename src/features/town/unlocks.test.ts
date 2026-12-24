import { test } from "node:test";
import assert from "node:assert/strict";
import { unlocksFor } from "./unlocks";

const daysAgo = (n: number) => new Date(Date.now() - n * 86400000);

test("新手依天數開放，老玩家全開", () => {
  assert.deepEqual(unlocksFor(undefined), { newbie: true, role: false, caravan: false });
  assert.deepEqual(unlocksFor(daysAgo(1.5)), { newbie: true, role: true, caravan: false });
  assert.deepEqual(unlocksFor(daysAgo(3.5)), { newbie: true, role: true, caravan: true });
  assert.deepEqual(unlocksFor(daysAgo(30)), { newbie: false, role: true, caravan: true });
});
