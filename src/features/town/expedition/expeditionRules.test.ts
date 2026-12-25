import { test } from "node:test";
import assert from "node:assert/strict";
import { town } from "../../../config";
import type { ExpeditionLeg } from "../../../types/db";
import { legMods, rollConditions, splitPool, tacticsFor, type LegInput } from "./expeditionRules";

const base: LegInput = {
  legIndex: 0,
  depth: 3,
  condition: "calm",
  previous: null,
  tactic: "guard",
  food: null,
  kit: null,
  job: null,
  hunterEase: 0,
  explorerYield: 0,
  rareMult: 1,
};

const leg = (userId: string, over: Partial<ExpeditionLeg> = {}): ExpeditionLeg => ({
  userId,
  tactic: "guard",
  won: true,
  floor: 3,
  items: { "backpack.iron": 10 },
  coins: 100,
  bonus: { items: {}, coins: 0 },
  lost: { items: {}, coins: 0 },
  report: [],
  ...over,
});

const total = (legs: ExpeditionLeg[]) => splitPool(legs).reduce((s, p) => s + p.coins, 0);

test("難度加成是相加的，深度 5 的最後一棒比較硬", () => {
  assert.equal(legMods({ ...base, legIndex: 2, tactic: "vault", previous: "push", condition: "rocks" }).boost, 1.15);
  assert.equal(legMods({ ...base, legIndex: 2, depth: 5 }).boost, 0.4);
  assert.equal(legMods({ ...base, legIndex: 2 }).boost, 0.2);
});

test("剋制職業抵掉路況並拿加給；工具只能減輕", () => {
  const countered = legMods({ ...base, condition: "rocks", job: "artisan" });
  assert.equal(countered.boost, 0);
  assert.equal(countered.bonusPct, 0.4);
  const kit = legMods({ ...base, condition: "rocks", kit: "kit" });
  assert.equal(kit.boost, 0.15);
  assert.equal(kit.countered, false);
});

test("加成下限 -50%", () => {
  assert.equal(legMods({ ...base, previous: "guard", food: "fine", hunterEase: 0.15 }).boost, -0.5);
});

test("第一次接棒沒有偵查，最後一棒換終局戰術", () => {
  assert.deepEqual(tacticsFor(0, false), ["guard", "push"]);
  assert.deepEqual(tacticsFor(0), ["guard", "push", "scout"]);
  assert.deepEqual(tacticsFor(2), ["safe", "vault", "rescue"]);
});

test("路況照權重抽", () => {
  assert.deepEqual(rollConditions(2, () => 0), ["calm", "calm"]);
  assert.deepEqual(rollConditions(1, () => 0.999), ["treasure"]);
});

test("一個人走完：沒有接力加成，全拿", () => {
  const legs = [leg("a"), leg("a"), leg("a")];
  const [share] = splitPool(legs);
  assert.equal(share.coins, 300);
  assert.equal(share.items["backpack.iron"], 30);
});

test("接力加成：兩人 +15%、三人 +30%", () => {
  assert.equal(total([leg("a"), leg("b")]), 230);
  assert.equal(total([leg("a"), leg("b"), leg("c")]), 390);
});

test("七成歸自己，三成依棒次平分", () => {
  const shares = splitPool([leg("a", { coins: 1000, items: {} }), leg("b", { coins: 0, items: {} })]);
  const by = Object.fromEntries(shares.map((s) => [s.userId, s.coins]));
  assert.equal(by.a, Math.floor(850 * 1.15));
  assert.equal(by.b, Math.floor(150 * 1.15));
});

test("護送回城救回打輸扣掉的部分", () => {
  const lost = { items: { "backpack.iron": 7 }, coins: 70 };
  const legs = [leg("a", { won: false, coins: 30, items: {}, lost }), leg("a", { tactic: "rescue", coins: 0, items: {} })];
  const [share] = splitPool(legs);
  assert.equal(share.coins, 100);
  assert.equal(share.items["backpack.iron"], 7);
});

test("護送那棒打輸就救不回", () => {
  const lost = { items: {}, coins: 70 };
  const legs = [leg("a", { won: false, coins: 30, items: {}, lost }), leg("a", { tactic: "rescue", won: false, coins: 0, items: {} })];
  assert.equal(total(legs), 30);
});

test("剋制加給歸接棒的人，帶人加給只給名單上的人", () => {
  const legs = [leg("a", { bonus: { items: {}, coins: 40 } }), leg("b")];
  const shares = splitPool(legs, new Set(["b"]));
  const by = Object.fromEntries(shares.map((s) => [s.userId, s.coins]));
  assert.equal(by.a, Math.floor(140 * 1.15));
  assert.equal(by.b, Math.floor(100 * 1.15 * 1.1));
});

test("打得到的每一層都有裝備費", () => {
  const fees = town.expedition.legFee as Record<string, number>;
  for (let floor = 1; floor <= Math.max(...town.expedition.depths); floor += 1) assert.ok(fees[String(floor)] > 0, `${floor}F`);
});
