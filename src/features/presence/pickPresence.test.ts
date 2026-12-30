import { test } from "node:test";
import assert from "node:assert/strict";
import { ActivityType } from "discord.js";

import { presence } from "../../config";
import { pickPresence, textsForHour } from "./pickPresence";

test("時段依序排列，文字不重複且不超過 Discord 的 128 字上限", () => {
  const hours = presence.slots.map((s) => s.fromHour);
  assert.deepEqual(hours, [...hours].sort((a, b) => a - b));
  const texts = presence.slots.flatMap((s) => s.texts);
  assert.equal(new Set(texts).size, texts.length);
  assert.ok(texts.every((t) => t.length > 0 && t.length <= 128));
});

test("凌晨沿用深夜時段，整點切到新時段", () => {
  const { slots } = presence;
  const night = slots[slots.length - 1].texts;
  assert.equal(textsForHour(0), night);
  assert.equal(textsForHour(5), night);
  assert.equal(textsForHour(6), slots[0].texts);
  assert.equal(textsForHour(23), night);
});

test("不會連續抽到同一個狀態", () => {
  for (let hour = 0; hour < 24; hour++) {
    for (const previous of [...textsForHour(hour), presence.stream.name]) {
      for (const r of [0, 0.25, 0.5, 0.75, 0.9999]) {
        assert.notEqual(pickPresence(hour, previous, () => r).name, previous);
      }
    }
  }
});

test("直播狀態帶連結，日常文字是自訂狀態", () => {
  const stream = pickPresence(10, null, () => 0.9999);
  assert.equal(stream.type, ActivityType.Streaming);
  assert.equal(stream.url, presence.stream.url);
  assert.equal(pickPresence(10, null, () => 0).type, ActivityType.Custom);
});
