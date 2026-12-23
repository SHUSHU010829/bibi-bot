// 抖內 session 過期排程：每 5 分鐘把 expiresAt 已到的 pending session 翻
// status=expired。MongoDB TTL 設 24 小時當「保留期」，業務上 30 分鐘該過
// 期由這個 cron 處理，避免 webhook 慢送進來時 doc 已被 mongo 刪掉。

import "colors";
import { donation } from "../../config";
import { registerCron } from "../../utils/cronRegistry";
import type { Client } from "discord.js";

async function sweepOnce(client: Client) {
  if (!client.donationSessionsCollection) return { expired: 0 };
  const now = new Date();
  const result = await client.donationSessionsCollection.updateMany(
    { status: "pending", expiresAt: { $lte: now } },
    { $set: { status: "expired", expiredAt: now } },
  );
  return { expired: result.modifiedCount || 0 };
}

async function donationSessionExpiryScheduler(client: Client) {
  if (!donation?.enabled) return;
  registerCron(client, {
    name: "donation.sessionExpiry",
    label: "抖內 session 過期掃描",
    schedule: "*/5 * * * *",
    runner: () => sweepOnce(client),
  });
}

export = donationSessionExpiryScheduler;
