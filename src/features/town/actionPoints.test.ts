import { test } from "node:test";
import assert from "node:assert/strict";

import { resolveAp, type ApContext, type ApState } from "./actionPoints";

const HOUR = 3600000;
const T0 = 1_000_000_000_000;

const ctx = (over: Partial<ApContext> = {}): ApContext => ({
  now: T0,
  today: "2026-12-24",
  regenMs: HOUR,
  cap: 36,
  bonus: 0,
  ...over,
});

const state = (over: Partial<ApState> = {}): ApState => ({
  ap: 0,
  ap_updated_at: T0,
  ap_bonus_date: "2026-12-24",
  ap_bonus_granted: 0,
  ...over,
});

test("每小時回 1 點，不滿一小時的零頭保留到下次", () => {
  const r = resolveAp(state(), ctx({ now: T0 + 2.5 * HOUR }));
  assert.equal(r.ap, 2);
  assert.equal(r.ap_updated_at, T0 + 2 * HOUR);
  assert.equal(r.nextRegenAt, T0 + 3 * HOUR);
  assert.equal(r.fullAt, T0 + 36 * HOUR);
});

test("回復不超過上限，滿了就停錶", () => {
  const r = resolveAp(state({ ap: 30 }), ctx({ now: T0 + 100 * HOUR }));
  assert.equal(r.ap, 36);
  assert.equal(r.ap_updated_at, T0 + 100 * HOUR);
  assert.equal(r.nextRegenAt, null);
});

test("換日發一次額外行動力，同一天不重發", () => {
  const first = resolveAp(state({ ap_bonus_date: "2026-12-23" }), ctx({ cap: 52, bonus: 16 }));
  assert.equal(first.ap, 16);
  assert.equal(first.ap_bonus_granted, 16);
  const again = resolveAp({ ...first, ap: 0 }, ctx({ cap: 52, bonus: 16 }));
  assert.equal(again.ap, 0);
});

test("白天才拿到身分只補差額", () => {
  const r = resolveAp(state({ ap: 10, ap_bonus_granted: 4 }), ctx({ cap: 48, bonus: 12 }));
  assert.equal(r.ap, 18);
  assert.equal(r.ap_bonus_granted, 12);
});

test("身分讀不到（加成 0）不會蓋掉當天的發放紀錄", () => {
  const r = resolveAp(state({ ap: 10, ap_bonus_granted: 8 }), ctx({ bonus: 0 }));
  assert.equal(r.ap, 10);
  assert.equal(r.ap_bonus_granted, 8);
  const back = resolveAp(r, ctx({ cap: 44, bonus: 8 }));
  assert.equal(back.ap, 10);
});

test("上限變低時超出的部分保留，不沒收也不回復", () => {
  const r = resolveAp(state({ ap: 50 }), ctx({ now: T0 + 5 * HOUR }));
  assert.equal(r.ap, 50);
});

test("滿行動力時的當日加成不會消失，花掉後補上", () => {
  const base = { now: 1000, today: "d1", regenMs: 3600000, cap: 44, bonus: 8 };
  const full = resolveAp({ ap: 44, ap_updated_at: 1000, ap_bonus_date: null, ap_bonus_granted: 0 }, base);
  assert.equal(full.ap_bonus_granted, 0);
  const after = resolveAp({ ...full, ap: 40 }, base);
  assert.equal(after.ap, 44);
  assert.equal(after.ap_bonus_granted, 4);
});
