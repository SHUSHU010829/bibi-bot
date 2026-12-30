import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "discord.js";
import { scheduledPosts } from "../../config";
import { DISCORD_LIMIT, duePosts, postText, runScheduledPosts, type ScheduledPost } from "./service";

const at = "2027-01-01T12:00:00+08:00";
const noon = Date.parse(at);
const post: ScheduledPost = { id: "t1", at, lines: ["第一行", "第二行"] };

function fakeClient(failTimes = 0) {
  const docs = new Map<string, Record<string, unknown>>();
  const messages: { content: string; allowedMentions: unknown }[] = [];
  let fails = failTimes;
  const client = {
    scheduledPostsCollection: {
      updateOne: async ({ _id }: { _id: string }, u: Record<string, object>, o?: { upsert?: boolean }) => {
        const had = docs.has(_id);
        if (!had && o?.upsert) docs.set(_id, { ...u.$setOnInsert });
        else if (had && u.$set) Object.assign(docs.get(_id)!, u.$set);
        return { upsertedCount: !had && o?.upsert ? 1 : 0 };
      },
      deleteOne: async ({ _id }: { _id: string }) => docs.delete(_id),
    },
    channels: {
      fetch: async () => ({
        isTextBased: () => true,
        send: async (m: { content: string; allowedMentions: unknown }) => {
          if (fails-- > 0) throw new Error("boom");
          messages.push(m);
          return { id: "m1" };
        },
      }),
    },
  } as unknown as Client;
  return { client, messages, docs };
}

test("時間沒到不發，到了才發，晚太多就不補", () => {
  assert.equal(duePosts([post], noon - 1, 1000).length, 0);
  assert.equal(duePosts([post], noon, 1000).length, 1);
  assert.equal(duePosts([post], noon + 1000, 1000).length, 1);
  assert.equal(duePosts([post], noon + 1001, 1000).length, 0);
});

test("同一篇只發一次，而且只標記指定的身分組", async () => {
  const { client, messages, docs } = fakeClient();
  await Promise.all([runScheduledPosts(client, [post], noon), runScheduledPosts(client, [post], noon)]);
  await runScheduledPosts(client, [post], noon + 60000);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].content, `<@&${scheduledPosts.mentionRoleId}>\n第一行\n第二行`);
  assert.deepEqual(messages[0].allowedMentions, { roles: [scheduledPosts.mentionRoleId] });
  assert.equal(docs.get("t1")?.messageId, "m1");
});

test("發送失敗會在下一次重試", async () => {
  const { client, messages } = fakeClient(1);
  assert.deepEqual((await runScheduledPosts(client, [post], noon)).sent, []);
  assert.deepEqual((await runScheduledPosts(client, [post], noon + 60000)).sent, ["t1"]);
  assert.equal(messages.length, 1);
});

test("設定裡的公告：id 不重複且能當 nonce、時間含時區、長度不超過 Discord 上限", () => {
  const posts = scheduledPosts.posts as ScheduledPost[];
  assert.equal(new Set(posts.map((p) => p.id)).size, posts.length);
  for (const p of posts) {
    assert.ok(p.id.length <= 25, p.id);
    assert.match(p.at, /T\d\d:\d\d:\d\d\+08:00$/, p.id);
    assert.ok(!Number.isNaN(Date.parse(p.at)), p.id);
    const text = postText(p);
    assert.ok(p.lines.length > 0 && text.length <= DISCORD_LIMIT, `${p.id}：${text.length} 字`);
  }
});
