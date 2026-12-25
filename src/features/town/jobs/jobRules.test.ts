import { test } from "node:test";
import assert from "node:assert/strict";
import {
  availableTalents,
  hasTalent,
  jobState,
  levelFromXp,
  rareMultOf,
  repairBonusOf,
  startingLevel,
  xpForLevel,
} from "./jobRules";

test("經驗換等級，滿級後不再往上", () => {
  assert.equal(levelFromXp(0).level, 1);
  assert.equal(levelFromXp(xpForLevel(5)).level, 5);
  assert.equal(levelFromXp(xpForLevel(5) - 1).level, 4);
  assert.deepEqual(levelFromXp(1_000_000), { level: 20, into: 1_000_000 - xpForLevel(20), need: 0 });
});

test("舊紀錄換起始等級，最高 5 級", () => {
  assert.equal(startingLevel("chef", 0), 1);
  assert.equal(startingLevel("chef", 1000), 3);
  assert.equal(startingLevel("merchant", 100_000), 5);
});

test("天賦 Lv5、Lv10 各二選一，Lv15 補一個沒選的", () => {
  const ids = (level: number, chosen: string[]) => availableTalents("chef", level, chosen).map((x) => x.id);
  assert.deepEqual(ids(4, []), []);
  assert.deepEqual(ids(12, []), ["big_pot", "private_dish"]);
  assert.deepEqual(ids(12, ["big_pot"]), ["saver", "prep"]);
  assert.deepEqual(ids(14, ["big_pot", "saver"]), []);
  assert.deepEqual(ids(15, ["big_pot", "saver"]), ["private_dish", "prep"]);
  assert.deepEqual(ids(20, ["big_pot", "saver", "prep"]), []);
});

test("天賦只在自己的職業生效", () => {
  const state = jobState({
    job: "adventurer",
    jobs: { adventurer: { xp: xpForLevel(10), talents: ["seeker"] }, artisan: { xp: 0, talents: ["solid"] } },
  });
  assert.equal(state.level, 10);
  assert.equal(rareMultOf(state), 2);
  assert.equal(hasTalent(state, "solid"), false);
  assert.equal(repairBonusOf(state), repairBonusOf(jobState(null)));
  assert.equal(repairBonusOf({ job: "artisan", level: 5, talents: ["solid"] }), 0.35);
});
