import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "discord.js";
import { scheduleOpening } from "./opening";

function fakeClient(flagSet: boolean) {
  let scans = 0;
  const empty = { toArray: async () => [] };
  const client = {
    serverFlagsCollection: { findOne: async () => (flagSet ? { value: true } : null), updateOne: async () => ({}) },
    miningProfilesCollection: { find: () => ((scans += 1), empty) },
    questProgressCollection: { find: () => empty },
  } as unknown as Client;
  return { client, scans: () => scans };
}
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

test("排到開鎮時間才發補償，之後收尾一次", async (t) => {
  process.env.TOWN_OPEN_AT = "2027-01-08T12:00:00+08:00";
  const at = Date.parse(process.env.TOWN_OPEN_AT);
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: at - 5000 });
  const { client, scans } = fakeClient(false);
  await scheduleOpening(client);
  t.mock.timers.tick(4999);
  await flush();
  assert.equal(scans(), 0);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(scans(), 1);
  t.mock.timers.tick(10 * 60 * 1000);
  await flush();
  assert.equal(scans(), 2);
  t.mock.timers.tick(60 * 60 * 1000);
  await flush();
  assert.equal(scans(), 2);
});

test("已經發完就不再跑；取消開鎮就不排", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.UTC(2027, 0, 9) });
  const done = fakeClient(true);
  await scheduleOpening(done.client);
  await flush();
  assert.equal(done.scans(), 0);
  process.env.TOWN_OPEN_AT = "never";
  const off = fakeClient(false);
  await scheduleOpening(off.client);
  t.mock.timers.tick(1e9);
  await flush();
  assert.equal(off.scans(), 0);
});
