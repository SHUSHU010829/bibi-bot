import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "discord.js";
import { developersId } from "../../config";
import { scheduleOpening } from "./opening";

function fakeClient(flagSet: boolean) {
  let scans = 0;
  let broken = false;
  const empty = { toArray: async () => [] };
  const sent: string[] = [];
  const client = {
    users: { fetch: async () => ({ send: async (m: { content: string }) => sent.push(m.content) }) },
    serverFlagsCollection: { findOne: async () => (flagSet ? { value: true } : null), updateOne: async () => ({}) },
    miningProfilesCollection: { find: () => {
        scans += 1;
        if (broken) throw new Error("斷線");
        return empty;
      } },
    questProgressCollection: { find: () => empty },
  } as unknown as Client;
  return { client, sent, scans: () => scans, fail: (on: boolean) => (broken = on) };
}
const flush = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
};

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

test("失敗會隔一段時間重試，並私訊開發者；格式錯也會通知", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.UTC(2027, 0, 9) });
  process.env.TOWN_OPEN_AT = "2027-01-08T12:00:00+08:00";
  const c = fakeClient(false);
  c.fail(true);
  await scheduleOpening(c.client);
  await flush();
  assert.equal(c.scans(), 1);
  t.mock.timers.tick(60 * 1000);
  await flush();
  assert.equal(c.scans(), 2);
  c.fail(false);
  t.mock.timers.tick(2 * 60 * 1000);
  await flush();
  assert.equal(c.scans(), 3);
  if (developersId.length) assert.match(c.sent.join(), /第 1 次失敗.*補償已發放/s);

  process.env.TOWN_OPEN_AT = "1/15 12:00";
  const bad = fakeClient(false);
  await scheduleOpening(bad.client);
  t.mock.timers.tick(1e9);
  await flush();
  assert.equal(bad.scans(), 0);
  if (developersId.length) assert.match(bad.sent.join(), /格式不對/);
});
