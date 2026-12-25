import { test } from "node:test";
import assert from "node:assert/strict";
import { festival } from "../../config";
import type { NianNightResult } from "../../types/db";
import * as clock from "./clock";
import * as rules from "./nianRules";

const cfg = festival.nian;
const nights = Array.from({ length: cfg.nights }, (_, i) => i + 1);

const result = (over: Partial<NianNightResult> = {}): NianNightResult => ({
  participants: 10,
  attackers: 10,
  watchers: 0,
  repairers: 0,
  hits: {},
  heldGates: ["east"],
  held: true,
  granaryAfter: 3,
  ...over,
});

const attack = (gate: string, item: string, extra = 0) => ({
  choice: "attack" as const,
  aim: { gate, item },
  extra,
});

test("每晚的時段首尾相接，封盤早於結算", () => {
  for (const n of nights) {
    const w = rules.nightWindow(n);
    assert.ok(w.startMs < w.bulletinMs && w.bulletinMs < w.lockMs && w.lockMs < w.endMs);
    if (n > 1) assert.equal(w.startMs, rules.nightWindow(n - 1).endMs);
    assert.equal(rules.nightAt(w.endMs - 1)?.night, n);
  }
  assert.equal(rules.nightWindow(1).endMs, clock.parseLocal("2027-02-05T23:00:00"));
  assert.equal(rules.nightWindow(cfg.nights).endMs, clock.parseLocal("2027-02-12T23:00:00"));
  assert.equal(rules.nightAt(rules.nightWindow(cfg.nights).endMs), null);
});

test("真線索合起來剛好推得出唯一答案", () => {
  for (const n of nights) {
    for (let i = 0; i < 50; i += 1) {
      const answer = rules.rollAnswer(n);
      const truths = rules.buildDeck(n, answer).filter((s) => rules.isTrue(s, answer));
      const gates = cfg.gates.map((g) => g.key);
      const items = cfg.items.map((x) => x.key);
      if (rules.isFinalNight(n)) {
        for (const g of gates) {
          assert.deepEqual(items.filter((x) => !truths.includes(`${g}:${x}`)), [answer[g]]);
        }
        assert.equal(new Set(Object.values(answer)).size, 3);
      } else {
        const [gate, item] = Object.entries(answer)[0];
        assert.deepEqual(gates.filter((g) => !truths.includes(`gate:${g}`)), [gate]);
        assert.deepEqual(items.filter((x) => !truths.includes(`item:${x}`)), [item]);
      }
    }
  }
});

test("假線索從設定的那晚開始，而且只有一條", () => {
  for (const n of nights) {
    const answer = rules.rollAnswer(n);
    const fakes = rules.buildDeck(n, answer).filter((s) => !rules.isTrue(s, answer));
    assert.equal(fakes.length, n >= cfg.fakeFromNight ? 1 : 0);
  }
});

test("血量看前三晚平均人數，守更最多減 2，並有上下限", () => {
  assert.equal(rules.totalHp(1, []), 3);
  assert.equal(rules.totalHp(2, [result({ participants: 1 })]), 3);
  assert.equal(rules.totalHp(2, [result({ participants: 12 })]), 12);
  assert.equal(rules.totalHp(5, [99, 10, 10, 13].map((p) => result({ participants: p }))), 11);
  assert.equal(rules.totalHp(2, [result({ participants: 80 })]), 30);
  assert.equal(rules.totalHp(2, [result({ participants: 12, watchers: 9 })]), 10);
  assert.equal(rules.totalHp(2, [result({ participants: 3, watchers: 2 })]), 1);
});

test("最後一晚血量分到三門，每門至少 1", () => {
  const answer = { east: "paper", south: "lantern", west: "firecracker" };
  assert.deepEqual(rules.splitHp(answer, 11), { east: 4, south: 4, west: 3 });
  assert.deepEqual(rules.splitHp(answer, 1), { east: 1, south: 1, west: 1 });
});

test("只有門和東西都對才算打中，多丟的份數有用", () => {
  const night = { night: 3, answer: { east: "paper" }, gateHp: { east: 3 } };
  const win = rules.resolveNight(night, [attack("east", "paper", 2), attack("east", "lantern", 2)], 3);
  assert.deepEqual([win.hits.east, win.held, win.granaryAfter], [3, true, 3]);
  const lose = rules.resolveNight(night, [attack("east", "paper", 1), attack("west", "paper", 2)], 3);
  assert.deepEqual([lose.hits.east, lose.held, lose.granaryAfter], [2, false, 2]);
});

test("第一晚保底；沒人出手不扣糧；兩人修糧倉補一格", () => {
  const first = { night: 1, answer: { east: "paper" }, gateHp: { east: 3 } };
  assert.equal(rules.resolveNight(first, [attack("west", "paper")], 3).held, true);
  const night = { ...first, night: 3 };
  assert.equal(rules.resolveNight(night, [], 2).granaryAfter, 2);
  const repair = { choice: "repair" as const, aim: null, extra: 0 };
  assert.equal(rules.resolveNight(night, [repair], 2).granaryAfter, 1);
  assert.equal(rules.resolveNight(night, [repair, repair], 2).granaryAfter, 2);
  assert.equal(rules.resolveNight(night, [attack("west", "paper")], 0).granaryAfter, 0);
});

test("寶箱份數＝剩下的糧倉＋最後一晚守住的門", () => {
  assert.equal(rules.chestShares([]), 0);
  assert.equal(rules.chestShares([{ night: 3, result: result({ granaryAfter: 2 }) }]), 2);
  const last = result({ granaryAfter: 1, heldGates: ["east", "west"] });
  assert.equal(rules.chestShares([{ night: cfg.nights, result: last }]), 3);
});
