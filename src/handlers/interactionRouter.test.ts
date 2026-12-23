import { test } from "node:test";
import assert from "node:assert/strict";

import { InteractionRouter, type InteractionHandler } from "./interactionRouter";

function handler(prefixes?: readonly string[]): InteractionHandler {
  const fn: InteractionHandler = () => undefined;
  if (prefixes) fn.customIdPrefixes = prefixes;
  return fn;
}

function router(spec: Record<string, readonly string[] | undefined>) {
  return new InteractionRouter(
    Object.entries(spec).map(([file, prefixes]) => ({ file, fn: handler(prefixes) })),
  );
}

test("只叫前綴命中的 handler", () => {
  const r = router({ a: ["fish_"], b: ["mine_"], c: ["mine_bag_"] });
  assert.deepEqual(r.matchedFiles("fish_again_123"), ["a"]);
  assert.deepEqual(r.matchedFiles("mine_bag_123"), ["b", "c"]);
  assert.deepEqual(r.matchedFiles("shop_buy_1"), []);
});

test("沒宣告前綴的 handler 一律照跑（退化成重構前的行為）", () => {
  const r = router({ a: ["fish_"], legacy: undefined, z: ["mine_"] });
  assert.deepEqual(r.matchedFiles("fish_1"), ["a", "legacy"]);
  assert.deepEqual(r.matchedFiles("whatever"), ["legacy"]);
  assert.deepEqual(r.matchedFiles(null), ["legacy"]);
});

test("候選清單維持原本的檔名順序，不是前綴長度順序", () => {
  const r = router({
    "1_long": ["gc_view_club_"],
    "2_always": undefined,
    "3_short": ["gc_"],
  });
  assert.deepEqual(r.matchedFiles("gc_view_club_9"), ["1_long", "2_always", "3_short"]);
});

test("同一支 handler 宣告多個前綴只會被叫一次", () => {
  const r = router({ a: ["boss_item_", "boss_items_", "boss_"] });
  assert.deepEqual(r.matchedFiles("boss_items_1"), ["a"]);
});

test("customId 比最短前綴還短時不會誤判", () => {
  const r = router({ a: ["mining_appraise_"] });
  assert.deepEqual(r.matchedFiles("mining"), []);
  assert.deepEqual(r.matchedFiles(""), []);
});

test("stats 反映標註進度", () => {
  const r = router({ a: ["x_"], b: ["y_", "z_"], c: undefined });
  assert.deepEqual(r.stats, { total: 3, routed: 2, always: 1, prefixes: 3 });
});
