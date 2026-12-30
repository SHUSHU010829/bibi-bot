// 時間到就發一次的公告。內容與時間在 config/scheduledPosts.json。
import type { Client, SendableChannels } from "discord.js";
import { scheduledPosts } from "../../config";
import { errMessage } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

export interface ScheduledPost {
  /** 不可重複、不可改：用來記住這篇發過了 */
  id: string;
  /** 含時區的 ISO 時間，例如 2027-01-01T12:00:00+08:00 */
  at: string;
  /** 一個元素一行 */
  lines: string[];
}

export const DISCORD_LIMIT = 2000;

export const postText = (post: ScheduledPost): string =>
  [`<@&${scheduledPosts.mentionRoleId}>`, ...post.lines].join("\n");

/** 已到時間、且沒有晚超過 lateLimitMs 的公告（重啟或部署錯過整點時會補發） */
export function duePosts(posts: ScheduledPost[], now: number, lateLimitMs: number): ScheduledPost[] {
  return posts.filter((p) => {
    const late = now - Date.parse(p.at);
    return late >= 0 && late <= lateLimitMs;
  });
}

/** 先佔位再發，同一篇只會有一次成功；發送失敗就放掉，下一分鐘重試。 */
async function claim(client: Client, id: string): Promise<boolean> {
  const res = await client.scheduledPostsCollection.updateOne(
    { _id: id },
    { $setOnInsert: { claimedAt: new Date() } },
    { upsert: true },
  );
  return res.upsertedCount === 1;
}

export async function runScheduledPosts(
  client: Client,
  posts: ScheduledPost[] = scheduledPosts.posts as ScheduledPost[],
  now = Date.now(),
): Promise<{ sent: string[] }> {
  const sent: string[] = [];
  for (const post of duePosts(posts, now, scheduledPosts.lateLimitMs)) {
    if (!(await claim(client, post.id))) continue;
    try {
      const channel = (await client.channels.fetch(scheduledPosts.channelId)) as SendableChannels | null;
      if (!channel?.isTextBased?.()) throw new Error(`頻道 ${scheduledPosts.channelId} 不是文字頻道`);
      const message = await channel.send({
        content: postText(post),
        allowedMentions: { roles: [scheduledPosts.mentionRoleId] },
        // 上一次其實有送達、只是回應逾時的話，Discord 會用 nonce 擋掉重複
        nonce: post.id,
        enforceNonce: true,
      });
      sent.push(post.id);
      await client.scheduledPostsCollection
        .updateOne({ _id: post.id }, { $set: { sentAt: new Date(), messageId: message.id } })
        .catch((e) => logger.warn(`[POST] ${post.id} 已發送，但紀錄更新失敗：${errMessage(e)}`));
    } catch (e) {
      await client.scheduledPostsCollection.deleteOne({ _id: post.id });
      logger.error(`[POST] ${post.id} 發送失敗，下次重試：${errMessage(e)}`);
    }
  }
  return { sent };
}
