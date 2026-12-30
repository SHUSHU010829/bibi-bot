import type { Client } from "discord.js";
import { scheduledPosts } from "../../config";
import { runScheduledPosts } from "../../features/scheduledPosts/service";
import { registerCron } from "../../utils/cronRegistry";

async function scheduledPostScheduler(client: Client) {
  if (!scheduledPosts.enabled) return;
  registerCron(client, {
    name: "scheduledPosts",
    label: "定時公告",
    schedule: scheduledPosts.cronSchedule,
    timezone: scheduledPosts.timezone,
    // 停用後要重啟才會恢復，會漏掉後面的公告
    maxConsecutiveErrors: Infinity,
    runner: () => runScheduledPosts(client),
  });
}

export = scheduledPostScheduler;
