import type { Client } from "discord.js";
import { todayIso } from "./coinDate";

// 指定 source 群組今日已入帳的合計（每日上限檢查用）。
export async function getTodayCoinsBySources(
  client: Client,
  userId: string,
  guildId: string,
  sources: string[],
): Promise<number> {
  if (!client.coinTransactionsCollection) return 0;
  const agg = await client.coinTransactionsCollection
    .aggregate<{ total: number }>([
      {
        $match: {
          userId,
          guildId,
          source: { $in: sources },
          date: todayIso(),
        },
      },
      { $group: { _id: null, total: { $sum: "$amount" } } },
    ])
    .toArray();

  return agg[0]?.total || 0;
}
