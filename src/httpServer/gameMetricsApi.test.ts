import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import type { Client } from "discord.js";

import createGameMetricsRouter = require("./gameMetricsApi");
import { summarizeExpeditions, summarizeTrips } from "../features/metrics/townMetrics";
import { fishing, mining } from "../config";

const calls: number[] = [];
let server: Server;
let base = "";
const saved = { token: process.env.GAME_METRICS_TOKEN, guild: process.env.GUILD_ID };

const get = (query = "", token?: string) =>
  fetch(`${base}${query}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });

const daysOf = async (query: string) =>
  ((await (await get(query, "right-token")).json()) as { days: number }).days;

before(async () => {
  process.env.GUILD_ID = "test-guild";
  process.env.GAME_METRICS_TOKEN = "right-token";
  const app = express();
  app.use("/m", createGameMetricsRouter({} as Client, (async (_c: Client, _g: string, days: number) => {
    calls.push(days);
    return { days };
  }) as never));
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/m`;
});

after(() => {
  server.close();
  for (const [key, value] of [["GAME_METRICS_TOKEN", saved.token], ["GUILD_ID", saved.guild]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test("沒帶或帶錯權杖都拒絕，沒設定權杖時整個停用", async () => {
  assert.equal((await get()).status, 401);
  assert.equal((await get("", "wrong")).status, 401);
  delete process.env.GAME_METRICS_TOKEN;
  assert.equal((await get("", "right-token")).status, 503);
  assert.equal((await get()).status, 503);
  process.env.GAME_METRICS_TOKEN = "  ";
  assert.equal((await get()).status, 503);
  process.env.GAME_METRICS_TOKEN = "right-token";
  assert.deepEqual(calls, []);
});

test("權杖頭尾有空白也能通過", async () => {
  process.env.GAME_METRICS_TOKEN = "right-token  ";
  assert.equal((await get("?days=1", "right-token")).status, 200);
  process.env.GAME_METRICS_TOKEN = "right-token";
  calls.length = 0;
});

test("天數有上下限，短時間內重複查詢用快取", async () => {
  assert.equal(await daysOf(""), 7);
  assert.equal(await daysOf("?days=999"), 29);
  assert.equal(await daysOf("?days=-3"), 7);
  assert.deepEqual(calls, [7, 29]);
});

test("出勤統計算出每趟估值，不含玩家 ID", () => {
  const ore = Object.keys(mining.ores)[0] as keyof typeof mining.ores;
  const fish = Object.keys(fishing.fish)[0] as keyof typeof fishing.fish;
  const result = summarizeTrips([
    { userId: "u-secret", location: "mine", option: "", segment: 3, outcome: "done", haul: { items: { [`backpack.${ore}`]: 2 }, coins: { work: 10 } } },
    { userId: "u-secret", location: "mine", option: "", segment: 1, outcome: "fail", haul: { items: { other_thing: 4 }, coins: {} } },
    { userId: "u-other", location: "water", option: "river", segment: 2, outcome: "stop", haul: { items: { [`fish_bag.${fish}`]: 1 } } },
  ]);
  const mine = result.find((r) => r.location === "mine")!;
  assert.equal(mine.trips, 2);
  assert.equal(mine.players, 1);
  assert.equal(mine.avgSegments, 2);
  assert.equal(mine.unpricedItems, 4);
  assert.equal(mine.avgValue, Math.round((mining.ores[ore].price * 2 + 10) / 2));
  assert.deepEqual(mine.outcomes, { done: 1, fail: 1 });
  assert.equal(result.find((r) => r.location === "water")!.avgValue, fishing.fish[fish].price);
  assert.ok(!JSON.stringify(result).includes("u-"));
});

test("遠征統計算出主題占比與勝率，不含玩家 ID", () => {
  const leg = (userId: string, won: boolean) => ({ userId, won });
  const result = summarizeExpeditions([
    { theme: "a", depth: 2, legs: [leg("u-1", true), leg("u-2", false)] },
    { theme: "a", depth: 4, legs: [leg("u-1", true), leg("u-3", true)] },
    { theme: "b", depth: 1, legs: [leg("u-1", false)] },
    { theme: "b", depth: 9, legs: [] },
    { theme: "c", depth: 9 },
  ]);
  assert.equal(result.emptyGroups, 2);
  assert.equal(result.themes.length, 2);
  assert.deepEqual(result.themes[0], { theme: "a", runs: 2, players: 3, avgDepth: 3, legs: 4, legWinRate: 0.75, shareOfRuns: 2 / 3 });
  assert.equal(result.themes[1].avgDepth, 1);
  assert.ok(!JSON.stringify(result).includes("u-"));
});
