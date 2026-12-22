// 拉霸 Jackpot Pool：每 guild 一筆。
// - 每筆下注：amount * contributionRate 進池
// - 七七七 jackpot：原本 base payout + 整池金額一次帶走，剩 seedAmount 重置

import type { Client } from "discord.js";
import type { WithId } from "mongodb";
import { casino } from "../../../config";
import type { JackpotPoolDoc } from "../../../types/db/casino";

export function getCfg() {
  return casino?.slot?.jackpotPool || {};
}

export async function getPool(
  client: Client,
  guildId: string
): Promise<WithId<JackpotPoolDoc> | null> {
  if (!client.jackpotPoolCollection) return null;
  const cfg = getCfg();
  const seed = cfg.seedAmount ?? 5000;
  return client.jackpotPoolCollection.findOneAndUpdate(
    { guildId, game: "slot" },
    {
      $setOnInsert: {
        guildId,
        game: "slot",
        amount: seed,
        seed,
        createdAt: new Date(),
      },
    },
    { upsert: true, returnDocument: "after" }
  );
}

export async function contribute(
  client: Client,
  guildId: string,
  bet: number
): Promise<number> {
  const cfg = getCfg();
  if (!cfg.enabled) return 0;
  if (!client.jackpotPoolCollection) return 0;
  const rate = cfg.contributionRate ?? 0.03;
  const inc = Math.max(0, Math.floor(bet * rate));
  if (inc <= 0) return 0;
  const seed = cfg.seedAmount ?? 5000;
  // 先確保 doc 存在且帶 seed amount，避免新池從 0 開始累積
  await client.jackpotPoolCollection.updateOne(
    { guildId, game: "slot" },
    {
      $setOnInsert: {
        guildId,
        game: "slot",
        amount: seed,
        seed,
        createdAt: new Date(),
      },
    },
    { upsert: true }
  );
  await client.jackpotPoolCollection.updateOne(
    { guildId, game: "slot" },
    {
      $inc: { amount: inc, totalContributed: inc },
      $set: { updatedAt: new Date() },
    }
  );
  return inc;
}

// 爆池：把當前 pool 取出（扣回 seed），原子操作避免併發。
export async function bustPool(
  client: Client,
  guildId: string
): Promise<number> {
  const cfg = getCfg();
  if (!client.jackpotPoolCollection) return 0;
  const seed = cfg.seedAmount ?? 5000;
  const before = await client.jackpotPoolCollection.findOne({
    guildId,
    game: "slot",
  });
  if (!before) {
    await client.jackpotPoolCollection.insertOne({
      guildId,
      game: "slot",
      amount: seed,
      seed,
      createdAt: new Date(),
    });
    return 0;
  }
  const current = before.amount || 0;
  const won = Math.max(0, current - seed);
  await client.jackpotPoolCollection.updateOne(
    { guildId, game: "slot", amount: current },
    {
      $set: {
        amount: seed,
        lastBustAt: new Date(),
        announcedMilestones: [],
      },
      $inc: { bustCount: 1, totalPaid: won },
    }
  );
  return won;
}
