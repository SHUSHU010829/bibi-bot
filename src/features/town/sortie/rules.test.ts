import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyHaul, keepOnFail, rollPortions, rollRisk, stochasticRound, weeklyZones, yieldMultiplier } from "./rules";

test("份量落在 0.2 到 1.4", () => {
  assert.equal(rollPortions(() => 0), 0.2);
  assert.equal(rollPortions(() => 0.999999), 1.4);
});

test("風險偏移後仍在三級之內", () => {
  assert.equal(rollRisk(1, () => 0.99), 2);
  assert.equal(rollRisk(-1, () => 0), 0);
  assert.equal(rollRisk(1, () => 0), 1);
});

test("機率進位", () => {
  assert.equal(stochasticRound(2.3, () => 0.2), 3);
  assert.equal(stochasticRound(2.3, () => 0.4), 2);
});

test("首趟加成、第四趟起疲勞", () => {
  const base = { tierIndex: 0, buildingLevel: 0 };
  assert.equal(yieldMultiplier({ ...base, tripsBefore: 0 }).mult, 1.3);
  assert.equal(yieldMultiplier({ ...base, tripsBefore: 2 }).mult, 1);
  assert.equal(yieldMultiplier({ ...base, tripsBefore: 3 }).mult, 0.75);
});

test("工具與公會建築加成相乘", () => {
  const { mult } = yieldMultiplier({ tripsBefore: 1, tierIndex: 4, buildingLevel: 3 });
  assert.equal(Math.round(mult * 1000), 1760);
});

test("熱區與危險區同一週固定，危險區不會是地城", () => {
  for (let week = 1; week <= 52; week += 1) {
    const zones = weeklyZones("g1", `2027-W${week}`);
    assert.deepEqual(zones, weeklyZones("g1", `2027-W${week}`));
    assert.notEqual(zones.danger, "dungeon");
  }
});

test("失敗只帶回三成，紀錄與經驗不打折", () => {
  const haul = emptyHaul();
  haul.items["backpack.iron"] = 10;
  haul.coins.work = 101;
  haul.xp = 50;
  haul.ores.push(["iron", 10]);
  const kept = keepOnFail(haul, () => 0.99);
  assert.equal(kept.items["backpack.iron"], 3);
  assert.equal(kept.coins.work, 30);
  assert.equal(kept.xp, 50);
  assert.equal(kept.ores.length, 1);
  assert.equal(haul.items["backpack.iron"], 10);
});
