import { test } from "node:test";
import assert from "node:assert/strict";
import { town } from "../../../config";
import type { ExpeditionLeg } from "../../../types/db";
import { legMods, recoverRatio, rollConditions, splitPool, tacticsFor, type LegInput } from "./expeditionRules";

const base: LegInput = {
  legIndex: 0,
  floor: 3,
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

test("難度加成是相加的，打 5F 的最後一棒比較硬", () => {
  assert.equal(legMods({ ...base, legIndex: 2, tactic: "vault", previous: "push", condition: "rocks" }).boost, 1.15);
  assert.equal(legMods({ ...base, legIndex: 2, floor: 5 }).boost, 0.4);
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

test("沒有作用的戰術不會出現", () => {
  assert.deepEqual(tacticsFor(0), ["guard", "push", "scout"]);
  assert.deepEqual(tacticsFor(0, { veteran: false }), ["guard", "push"]);
  assert.deepEqual(tacticsFor(0, { revealed: true }), ["guard", "push"]);
  assert.deepEqual(tacticsFor(1), ["guard", "push"]);
  assert.deepEqual(tacticsFor(2), ["safe", "vault"]);
  assert.deepEqual(tacticsFor(2, { hasLoss: true }), ["safe", "vault", "rescue"]);
  assert.deepEqual(tacticsFor(2, { lowered: true, hasLoss: true }), ["safe", "rescue"]);
});

test("自選淺樓層不出稀有素材", () => {
  assert.equal(legMods({ ...base, legIndex: 2 }).rare, true);
  assert.equal(legMods({ ...base, legIndex: 2, condition: "treasure", lowered: true }).rare, false);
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

test("開路獎勵要下一棒打贏才入帳", () => {
  const held = { items: {}, coins: 20 };
  const pushed = leg("a", { tactic: "push", held });
  assert.equal(total([pushed, leg("a")]), 220);
  assert.equal(total([pushed, leg("a", { won: false })]), 200);
  assert.equal(total([pushed]), 100);
});

test("護送者先抽一半救回的收穫，其餘照分帳規則", () => {
  const lost = { items: {}, coins: 700 };
  const legs = [leg("a", { won: false, coins: 300, items: {}, lost }), leg("b", { tactic: "rescue", coins: 0, items: {} })];
  const by = Object.fromEntries(splitPool(legs).map((s) => [s.userId, s.coins]));
  // a：自己那棒 650 的七成加三成的一半；b：三成的一半加抽成 350
  assert.equal(by.a, Math.floor((650 * 0.85) * 1.15));
  assert.equal(by.b, Math.floor((650 * 0.15 + 350) * 1.15));
});

test("救回量依護送者樓層", () => {
  assert.equal(recoverRatio(3, 3), 1);
  assert.equal(recoverRatio(5, 3), 1);
  assert.equal(recoverRatio(1, 5), 1 / 5.5);
  const lost = (userId: string) =>
    leg(userId, { floor: 5, won: false, items: {}, coins: 1650, lost: { items: {}, coins: 3850 } });
  const shallow = [lost("a"), lost("b"), leg("c", { floor: 1, tactic: "rescue", items: {}, coins: 500 })];
  const honest = ["a", "b", "c"].map((u) => leg(u, { items: {}, coins: 2600 }));
  assert.ok(total(shallow) < total(honest));
});
