import type { Client } from "discord.js";
import { DateTime } from "luxon";
import { coinSystem } from "../../config";

export const getTodayCoinsBySources = async (
  client: Client,
  userId: string,
  guildId: string,
  sources: string[],
): Promise<number> => {
  if (!client.coinTransactionsCollection) return 0;
  const tz = coinSystem?.daily?.resetTimezone || "Asia/Taipei";
  const today = DateTime.now().setZone(tz).toISODate();

  const agg = await client.coinTransactionsCollection
    .aggregate<{ total: number }>([
      {
        $match: {
          userId,
          guildId,
          source: { $in: sources },
          date: today,
        },
      },
      { $group: { _id: null, total: { $sum: "$amount" } } },
    ])
    .toArray();

  return agg[0]?.total || 0;
};
