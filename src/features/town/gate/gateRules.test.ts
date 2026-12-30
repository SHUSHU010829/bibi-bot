import { test } from "node:test";
import assert from "node:assert/strict";
import { DateTime } from "luxon";
import { SCENE_KEYS, cfg, isQuiet, openingSlot, parseNumber, pickScene, settleScene, type Choice } from "./gateRules";

const at = (iso: string) => DateTime.fromISO(iso, { zone: "Asia/Taipei" }).toMillis();
const picks = (...values: number[]): Choice[] => values.map((v, i) => [`u${i}`, v]);
const rewards = (scene: string, ...values: number[]) => [...settleScene(scene, picks(...values)).rewards.values()];

test("週三、日 20:00 開場，22:00 截止，晚一小時內可以補開", () => {
  assert.equal(openingSlot(at("2027-01-10T19:59"), false), null);
  const slot = openingSlot(at("2027-01-10T20:00"), false);
  assert.equal(slot?.day, "2027-01-10");
  assert.equal(slot?.closesAt.getTime(), at("2027-01-10T22:00"));
  assert.ok(openingSlot(at("2027-01-10T20:55"), false));
  assert.equal(openingSlot(at("2027-01-10T21:00"), false), null);
  assert.ok(openingSlot(at("2027-01-13T20:00"), false));
  assert.equal(openingSlot(at("2027-01-12T20:00"), false), null);
});

test("春節暫停，人少時只留週日", () => {
  assert.equal(openingSlot(at("2027-02-07T20:00"), false), null);
  assert.ok(openingSlot(at("2027-02-21T20:00"), false));
  assert.equal(openingSlot(at("2027-01-13T20:00"), true), null);
  assert.ok(openingSlot(at("2027-01-10T20:00"), true));
});

test("連續四場不到五人才算冷清", () => {
  const round = (n: number) => ({ choices: Object.fromEntries(picks(...Array(n).fill(0))) });
  assert.equal(isQuiet([round(1), round(2), round(4)]), false);
  assert.equal(isQuiet([round(1), round(2), round(4), round(0)]), true);
  assert.equal(isQuiet([round(5), round(2), round(4), round(0)]), false);
});

test("四週內不出重複的題目", () => {
  const now = at("2027-03-03T20:00");
  const recent: { scene: string; created_at: Date }[] = [];
  for (let i = 0; i < 40; i += 1) {
    const time = now + i * 3.5 * 86400000;
    const scene = pickScene(recent, time);
    assert.ok(!recent.some((e) => e.scene === scene && time - e.created_at.getTime() < 27 * 86400000));
    recent.unshift({ scene, created_at: new Date(time) });
  }
  assert.equal(new Set(recent.map((e) => e.scene)).size, SCENE_KEYS.length);
});

test("各題的獎勵", () => {
  assert.deepEqual(rewards("cart", 1, 1, 2), [300, 300, 300]);
  assert.deepEqual(rewards("cart", 0, 1, 2), [600, 900, 600]);
  assert.deepEqual(rewards("cart", 0, 1, 1, 1, 2), [450, 600, 600, 600, 450]);
  assert.deepEqual(rewards("cart", 0, 0, 1), [450, 450, 600]);
  assert.deepEqual(rewards("fork", 0, 0, 1), [300, 300, 900]);
  assert.deepEqual(rewards("fork", 0, 1), [600, 600]);
  assert.deepEqual(rewards("fork", 0, 0), [300, 300]);
  assert.deepEqual(rewards("number", 1, 1, 9, 3, 20, 12), [300, 300, 700, 900, 300, 500]);
  assert.deepEqual(rewards("number", 1, 1), [300, 300]);
  assert.deepEqual(rewards("meeting", 0, 0, 1), [600, 600, 300]);
  assert.deepEqual(rewards("meeting", 0, 1), [600, 600]);
  assert.deepEqual(rewards("pie", 0, 0), [500, 500]);
  assert.deepEqual(rewards("pie", 0, 1), [300, 900]);
  assert.deepEqual(rewards("pie", 1, 1, 0), [300, 300, 300]);
  assert.deepEqual(rewards("pair", 2, 2, 0), [900, 900, 300]);
  assert.deepEqual(rewards("pair", 2, 2, 2), [300, 300, 300]);
  assert.deepEqual(rewards("watch", 0, 1, 2), [600, 600, 900]);
  assert.deepEqual(rewards("watch", 0, 2, 2), [300, 300, 300]);
  assert.deepEqual(rewards("average", 0, 50, 100), [300, 900, 300]);
  assert.deepEqual(rewards("average", 0, 0, 0, 0), [500, 500, 500, 500]);
});

test("任何組合都有基本獎、不超過 900，故事沒有漏填的欄位", () => {
  for (const scene of SCENE_KEYS) {
    const def = cfg().scenes[scene] as { options?: unknown[]; range?: { min: number; max: number } };
    const [min, max] = def.options ? [0, def.options.length - 1] : [def.range!.min, def.range!.max];
    for (let n = 0; n < 400; n += 1) {
      const values = Array.from({ length: n % 9 }, () => min + Math.floor(Math.random() * (max - min + 1)));
      const { rewards: paid, story } = settleScene(scene, picks(...values));
      assert.equal(paid.size, values.length);
      for (const amount of paid.values()) assert.ok(amount >= 300 && amount <= 900 && Number.isInteger(amount), `${scene} ${values} ${amount}`);
      assert.doesNotMatch(story, /undefined|\{|NaN/, `${scene} ${values}`);
    }
  }
});

test("只有一個人也拿得到基本獎", () => {
  assert.deepEqual(rewards("pie", 1), [300]);
});

test("數字題只收範圍內的整數", () => {
  assert.equal(parseNumber("average", " ３３ "), 33);
  assert.equal(parseNumber("average", "0"), 0);
  for (const bad of ["101", "-1", "3.5", "abc", ""]) assert.equal(parseNumber("average", bad), null);
});
