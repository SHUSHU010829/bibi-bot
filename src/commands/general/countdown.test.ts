import { test } from "node:test";
import assert from "node:assert/strict";
import { PermissionFlagsBits, PermissionsBitField } from "discord.js";
import { ObjectId } from "mongodb";
import command = require("./countdown");
import { buildAnnouncementContainer, buildListContainer, countdownMentions } from "../../features/countdown/countdownView";
import type { CountdownDoc } from "../../types/db";

const FUTURE = "2099-01-01";

function store(docs: CountdownDoc[] = []) {
  const collection = {
    find: () => ({ sort: () => ({ toArray: async () => docs.filter((d) => !d.finished) }) }),
    insertOne: async (d: CountdownDoc) => {
      const insertedId = new ObjectId();
      docs.push({ ...d, _id: insertedId });
      return { insertedId };
    },
    findOne: async ({ _id }: { _id: ObjectId }) => docs.find((d) => _id.equals(d._id!)) ?? null,
    deleteOne: async ({ _id }: { _id: ObjectId }) => {
      docs.splice(docs.findIndex((d) => _id.equals(d._id!)), 1);
    },
  };
  return { docs, client: { countdownsCollection: collection } as never };
}

function interaction(userId: string, admin: boolean, sub: string, options: Record<string, unknown>) {
  const replies: any[] = [];
  return {
    replies,
    text: () => JSON.stringify(replies.map((r) => r.components.map((c: any) => c.toJSON()))),
    raw: {
      guildId: "g",
      channelId: "c",
      user: { id: userId },
      memberPermissions: new PermissionsBitField(admin ? PermissionFlagsBits.Administrator : 0n),
      options: {
        getSubcommand: () => sub,
        getString: (n: string) => options[n] ?? null,
        getInteger: (n: string) => options[n] ?? null,
      },
      reply: async (p: unknown) => replies.push(p),
    } as never,
  };
}

async function call(client: never, userId: string, admin: boolean, sub: string, options = {}) {
  const i = interaction(userId, admin, sub, options);
  await command.run(client, i.raw);
  return i;
}

const add = { 標題: "@everyone 出遊", 日期: FUTURE };

test("玩家同時送出也不會超過每人 3 個，管理員不受限", async () => {
  const s = store();
  await Promise.all(Array.from({ length: 6 }, () => call(s.client, "p", false, "新增", add)));
  assert.equal(s.docs.length, 3);
  assert.match((await call(s.client, "p", false, "新增", add)).text(), /每人上限 3 個/);
  await Promise.all(Array.from({ length: 4 }, () => call(s.client, "a", true, "新增", add)));
  assert.equal(s.docs.length, 7);
});

test("玩家佔不滿全伺服器的名額，留給管理員", async () => {
  const s = store();
  for (let n = 0; n < 25; n++) await call(s.client, `p${n}`, false, "新增", add);
  assert.equal(s.docs.length, 20);
  await call(s.client, "a", true, "新增", add);
  assert.equal(s.docs.length, 21);
});

test("玩家的期間提醒不能太頻繁或太多次", async () => {
  const s = store();
  const plan = { 標題: "喝水", 開始日期: FUTURE, 結束日期: FUTURE };
  assert.match((await call(s.client, "p", false, "期間提醒", { ...plan, 間隔: 15 })).text(), /太頻繁/);
  assert.match(
    (await call(s.client, "p", false, "期間提醒", { ...plan, 結束日期: "2099-01-20", 間隔: 60 })).text(),
    /次數太多/,
  );
  assert.equal(s.docs.length, 0);
  await call(s.client, "p", false, "期間提醒", { ...plan, 間隔: 60 });
  await call(s.client, "a", true, "期間提醒", { ...plan, 間隔: 15 });
  assert.equal(s.docs.length, 2);
});

test("玩家建立的不能標記人並會署名，管理員的維持原樣", async () => {
  const s = store();
  const reply = await call(s.client, "p", false, "新增", add);
  assert.deepEqual(reply.replies[0].allowedMentions, { parse: [] });
  await call(s.client, "a", true, "新增", add);
  const [player, admin] = s.docs;
  assert.deepEqual(countdownMentions(player), { allowedMentions: { parse: [] } });
  assert.deepEqual(countdownMentions(admin), {});
  assert.match(JSON.stringify(buildAnnouncementContainer(player, "milestone", 3).toJSON()), /<@p>/);
  assert.doesNotMatch(JSON.stringify(buildAnnouncementContainer(admin, "milestone", 3).toJSON()), /<@a>/);
});

test("只能刪自己的，管理員都能刪", async () => {
  const s = store();
  await call(s.client, "p", false, "新增", add);
  const id = { 倒數: String(s.docs[0]._id) };
  assert.match((await call(s.client, "other", false, "刪除", id)).text(), /不是你的倒數/);
  assert.equal(s.docs.length, 1);
  await call(s.client, "a", true, "刪除", id);
  assert.equal(s.docs.length, 0);
});

test("列表全滿也在 Discord 上限內", async () => {
  const s = store();
  for (let n = 0; n < 25; n++) await call(s.client, "a", true, "新增", { 標題: "長".repeat(80), 日期: FUTURE });
  const list = buildListContainer(s.docs as never).toJSON();
  const chars = list.components.reduce((n, c: any) => n + (c.content?.length || 0), 0);
  assert.ok(chars <= 4000 && list.components.length <= 39);
});
