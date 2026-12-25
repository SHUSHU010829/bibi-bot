import "../../testing/homeGuild";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { ChannelType, Collection, PermissionFlagsBits, PermissionsBitField, type Client, type Guild, type GuildMember } from "discord.js";
import * as config from "../../config";
import getAllFiles = require("../../utils/getAllFiles");
import getLocalCommands = require("../../utils/getLocalCommands");
import createGuildSettingsRouter = require("../../httpServer/guildSettingsApi");
import { catalog, handlerModule } from "./catalog";
import { commandsForGuild } from "./commandRegistry";
import { describeSettings, validateSettings } from "./editor";
import {
  channelTargets,
  guildChannelId,
  guildCommandChannels,
  isCommandEnabled,
  isModuleEnabled,
  loadAll,
  saveSettings,
} from "./service";

const HOME = config.serverId;
const OTHER = "222222222222222222";
const ADMIN = "333333333333333333";
const PLAYER = "444444444444444444";

const ALL_PERMISSIONS = new PermissionsBitField(PermissionsBitField.All);
const empty = { modules: {}, channels: {}, roles: {}, commandChannels: {} };

function channel(id: string, type: ChannelType, { bot = ALL_PERMISSIONS, seen = true } = {}) {
  return {
    id,
    name: `頻道${id}`,
    type,
    parent: null,
    rawPosition: Number(id),
    permissionsFor: (who: { bot?: boolean }) =>
      who.bot ? bot : new PermissionsBitField(seen ? PermissionFlagsBits.ViewChannel : 0n),
  };
}

function member(id: string, permission: bigint) {
  return { id, permissions: new PermissionsBitField(permission) } as unknown as GuildMember;
}

const admin = member(ADMIN, PermissionFlagsBits.ManageGuild);
const player = member(PLAYER, 0n);

function makeGuild(id: string) {
  const channels = [
    channel("1", ChannelType.GuildText),
    channel("2", ChannelType.GuildVoice),
    channel("3", ChannelType.GuildText, { bot: new PermissionsBitField(PermissionFlagsBits.ViewChannel) }),
    channel("4", ChannelType.GuildText, { seen: false }),
  ];
  const registered: string[][] = [];
  const guild = {
    id,
    name: `伺服器${id}`,
    memberCount: 3,
    iconURL: () => null,
    channels: { cache: new Collection(channels.map((c) => [c.id, c])) },
    roles: {
      cache: new Collection([
        [id, { id, name: "@everyone", managed: false, position: 0 }],
        ["9", { id: "9", name: "活動", managed: false, position: 1 }],
        ["8", { id: "8", name: "機器人", managed: true, position: 2 }],
      ]),
    },
    members: {
      me: { bot: true },
      fetch: async (userId: string) => {
        const found = [admin, player].find((m) => m.id === userId);
        if (!found) throw new Error("Unknown Member");
        return found;
      },
    },
    commands: {
      set: async (list: { name: string }[]) => {
        registered.push(list.map((c) => c.name));
        return new Collection(list.map((c, i) => [String(i), { name: c.name, id: String(i) }]));
      },
    },
  };
  return { guild: guild as unknown as Guild, registered };
}

function makeClient(guilds: Guild[]) {
  return {
    guilds: { cache: new Collection(guilds.map((g) => [g.id, g])) },
    guildSettingsCollection: { updateOne: async () => ({}), find: () => ({ toArray: async () => [] }) },
    dashboardAuditLogCollection: { insertOne: async () => ({}) },
    stockMarketCollection: { findOne: async () => null, updateOne: async () => ({ upsertedCount: 0 }) },
    user: { id: "bot" },
  } as unknown as Client;
}

beforeEach(async () => {
  process.env.MULTI_GUILD_IDS = OTHER;
  await loadAll(makeClient([]));
});
afterEach(() => {
  delete process.env.MULTI_GUILD_IDS;
});

test("目錄涵蓋每個指令與每支事件 handler，而且沒有多餘項目", () => {
  const commands = getLocalCommands().filter((c) => !c.subcommandOnly && !c.deleted).map((c) => c.data.name);
  const listed = [...catalog.modules.flatMap((m) => m.commands), ...catalog.alwaysOnCommands];
  assert.deepEqual([...listed].sort(), [...commands].sort());

  const eventsDir = path.join(__dirname, "..", "..", "events");
  const handlers = getAllFiles(eventsDir, true)
    .flatMap((dir) => getAllFiles(dir))
    .filter((f) => /\.js$/.test(f) && !/\.test\.js$/.test(f))
    .map((f) => path.relative(eventsDir, f).replace(/\\/g, "/").replace(/\.js$/, ""))
    .filter((id) => !/^(ready|validations)\//.test(id));
  const listedHandlers = [...catalog.modules.flatMap((m) => m.handlers), ...catalog.alwaysOnHandlers];
  assert.deepEqual([...listedHandlers].sort(), [...handlers].sort());
  assert.equal(handlerModule(path.join(eventsDir, `${catalog.modules[0].handlers[0]}.js`))?.key, catalog.modules[0].key);
});

test("目錄引用的模組與選項說明都存在", () => {
  const keys = new Set(catalog.modules.map((m) => m.key));
  for (const m of catalog.modules) for (const r of m.requires || []) assert.ok(keys.has(r), `${m.key} 依賴 ${r}`);
  for (const c of catalog.channels) {
    if (c.module) assert.ok(keys.has(c.module), c.key);
    assert.ok(c.useGeneral || c.unsetLabel, `${c.key} 缺少沒設定時的說明`);
  }
});

test("主伺服器沒有設定時全部功能開著，公告沿用原本的頻道", () => {
  for (const m of catalog.modules) assert.equal(isModuleEnabled(HOME, m.key), true, m.key);
  assert.equal(guildChannelId(HOME, "boss"), config.boss.announceChannelId || null);
  assert.deepEqual(guildCommandChannels(HOME), config.commandChannels);
  const all = getLocalCommands().filter((c) => !c.subcommandOnly && !c.deleted);
  assert.equal(commandsForGuild(HOME).length, all.length);
});

test("其他伺服器沒設定頻道就不發公告，絕不退回主伺服器", async () => {
  for (const c of catalog.channels) assert.equal(guildChannelId(OTHER, c.key), null, c.key);
  const { guild } = makeGuild(OTHER);
  const client = makeClient([guild]);
  assert.ok(channelTargets(client, "boss").every((t) => t.guildId === HOME));

  await saveSettings(client, OTHER, { ...empty, channels: { general: "1", farm: null } }, ADMIN);
  assert.equal(guildChannelId(OTHER, "boss"), "1");
  assert.equal(guildChannelId(OTHER, "farm"), null);
  assert.equal(guildChannelId(OTHER, "welcome"), null);
});

test("關掉逼幣會連帶關掉依賴它的功能，原本的選擇保留", async () => {
  const { guild } = makeGuild(OTHER);
  await saveSettings(makeClient([guild]), OTHER, { ...empty, modules: { economy: false, casino: true } }, ADMIN);
  assert.equal(isModuleEnabled(OTHER, "casino"), false);
  assert.equal(isModuleEnabled(OTHER, "adventure"), false);
  assert.equal(isModuleEnabled(OTHER, "lifeTools"), true);
  assert.equal(describeSettings(guild, admin).modules.find((m) => m.key === "casino")?.enabled, true);
});

test("其他伺服器拿不到主伺服器專屬指令，預設沒有賭場", () => {
  const names = commandsForGuild(OTHER).map((c) => c.name);
  assert.ok(names.includes("help"));
  for (const m of catalog.modules.filter((x) => x.homeOnly || !x.defaultEnabled)) {
    for (const name of m.commands) assert.ok(!names.includes(name), name);
  }
  const quote = commandsForGuild(OTHER).find((c) => c.name === "情勒文");
  assert.ok(quote?.options?.length);
  assert.ok(quote.options.every((o) => o.name !== "新增"));
});

test("沒開放的伺服器不發公告", () => {
  process.env.MULTI_GUILD_IDS = "";
  assert.equal(guildChannelId(OTHER, "general"), null);
  assert.equal(isCommandEnabled(OTHER, "help"), true);
});

test("驗證擋下別的伺服器的頻道、錯的類型、缺權限與看不到的頻道", () => {
  const { guild } = makeGuild(OTHER);
  const check = (body: unknown) => validateSettings(guild, admin, body);
  assert.equal(check({ channels: { general: "1", memberCount: "2", boss: null } }).ok, true);
  for (const bad of [
    null,
    { modules: { homeServer: true } },
    { modules: { nope: true } },
    { modules: { economy: "yes" } },
    { modules: JSON.parse('{"__proto__": true}') },
    { channels: { general: "999" } },
    { channels: { general: "2" } },
    { channels: { general: "3" } },
    { channels: { general: "4" } },
    { channels: { levelUpFallback: "1" } },
    { roles: { seasonal: OTHER } },
    { roles: { seasonal: "8" } },
    { commandChannels: { general: ["2"] } },
    { commandChannels: { general: Array.from({ length: 11 }, (_, i) => String(i)) } },
  ]) {
    assert.equal(check(bad).ok, false, JSON.stringify(bad));
  }
  const missing = check({ channels: { general: "3" } });
  assert.match(missing.ok ? "" : missing.error, /發送訊息/);
});

test("頻道被刪掉不會擋住其他設定存檔", async () => {
  const { guild } = makeGuild(OTHER);
  await saveSettings(makeClient([guild]), OTHER, { ...empty, channels: { general: "777" } }, ADMIN);
  assert.equal(validateSettings(guild, admin, { channels: { general: "777" }, modules: { casino: true } }).ok, true);
});

test("設定 API：只有管理員能讀寫自己的伺服器，改開關後重新註冊指令", async () => {
  process.env.DASHBOARD_ADMIN_SECRET = "s";
  const home = makeGuild(HOME);
  const other = makeGuild(OTHER);
  const client = makeClient([home.guild, other.guild]);
  const app = express().use(express.json()).use("/x", createGuildSettingsRouter(client));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/x`;
  const call = async (p: string, user: string, guildId = OTHER, body?: unknown, secret = "s") => {
    const res = await fetch(base + p, {
      method: body ? "PUT" : "GET",
      headers: {
        authorization: `Bearer ${secret}`,
        "x-admin-user-id": user,
        "x-admin-guild-id": guildId,
        "content-type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  try {
    assert.equal((await call("/guilds", ADMIN, OTHER, undefined, "wrong")).status, 401);
    assert.equal((await call("/guilds", ADMIN)).body.guilds.length, 2);
    assert.equal((await call("/guilds", PLAYER)).body.guilds.length, 0);
    assert.equal((await call("/", PLAYER)).status, 403);

    const page = await call("/", ADMIN);
    assert.equal(page.status, 200);
    assert.ok(page.body.modules.every((m: { key: string }) => m.key !== "homeServer"));
    assert.ok(page.body.options.channels.every((c: { id: string }) => c.id !== "4"));

    const saved = await call("/", ADMIN, OTHER, { modules: { casino: true } });
    assert.deepEqual([saved.status, saved.body.commandsSynced], [200, true]);
    assert.ok(other.registered[0].includes("賭場"));
    assert.equal(home.registered.length, 0);

    await call("/", ADMIN, OTHER, { modules: { casino: true }, channels: { general: "1" } });
    assert.equal(other.registered.length, 1, "只改頻道不必重新註冊指令");

    assert.equal((await call("/", ADMIN, OTHER, { channels: { general: "2" } })).status, 400);
    process.env.MULTI_GUILD_IDS = "";
    assert.equal((await call("/", ADMIN)).status, 403);
  } finally {
    server.close();
    delete process.env.DASHBOARD_ADMIN_SECRET;
  }
});
