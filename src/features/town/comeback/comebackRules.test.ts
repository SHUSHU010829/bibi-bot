import { test } from "node:test";
import assert from "node:assert/strict";
import type { ComebackState } from "../../../types/db";
import { dueGifts, isFinished, returnedAt } from "./comebackRules";

const now = Date.now();
const ago = (days: number) => now - days * 86400000;
const state = (over: Partial<ComebackState> = {}): ComebackState => ({
  started_at: new Date(),
  claimed_at: new Date(),
  pack: "solo",
  paid: [],
  ...over,
});

test("停玩 30 天以上才算回來", () => {
  assert.equal(returnedAt([], now), now);
  assert.equal(returnedAt([ago(20)], now), null);
  assert.equal(returnedAt([ago(20), ago(1)], now), null);
  assert.equal(returnedAt([ago(3), ago(1)], now), ago(3));
  assert.equal(returnedAt([ago(40), ago(5)], now), ago(5));
  assert.equal(returnedAt([ago(33), ago(5)], now), null);
});

test("天天玩的人不會被當成回來", () => {
  assert.equal(returnedAt(Array.from({ length: 44 }, (_, i) => ago(43.5 - i)), now), null);
});

test("第二、三個出勤日各發一次", () => {
  assert.deepEqual(dueGifts(state(), 1), []);
  assert.deepEqual(dueGifts(state(), 2), ["day2"]);
  assert.deepEqual(dueGifts(state(), 5), ["day2", "day3"]);
  assert.deepEqual(dueGifts(state({ paid: ["day2"] }), 3), ["day3"]);
});

test("敘舊包要遠征完才算領完", () => {
  assert.equal(isFinished(state({ paid: ["day2", "day3"] })), true);
  assert.equal(isFinished(state({ pack: "friend", friend: "b", paid: ["day2", "day3"] })), false);
  assert.equal(isFinished(state({ pack: "friend", friend: "b", paid: ["day2", "day3", "friend"] })), true);
});
