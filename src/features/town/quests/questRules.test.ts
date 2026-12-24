import { test } from "node:test";
import assert from "node:assert/strict";
import { town } from "../../../config";
import { requestFor, weeklyVerdict } from "./questRules";

const goals = (done: string[]) => town.quests.goals.map((g) => ({ ...g, progress: done.includes(g.id) ? g.target : 0 }));

test("五個目標裡至少兩個要和別人有關", () => {
  assert.equal(weeklyVerdict(goals(["trips", "deep", "requests", "challenge", "helped"]), 10).complete, false);
  assert.equal(weeklyVerdict(goals(["trips", "deep", "requests", "helped", "escort"]), 10).complete, true);
});

test("活躍人數不到門檻時不要求互動目標", () => {
  assert.equal(weeklyVerdict(goals(["trips", "deep", "requests", "challenge", "helped"]), 2).complete, true);
});

test("同一人同一天拿到同一張委託", () => {
  assert.deepEqual(requestFor("123", "2027-01-01"), requestFor("123", "2027-01-01"));
});
