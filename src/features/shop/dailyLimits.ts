import type { Client } from "discord.js";
import { DateTime } from "luxon";

function startOfTodayTaipei(): Date {
  return DateTime.now().setZone("Asia/Taipei").startOf("day").toJSDate();
}

export async function getTodayBoughtQty(
  client: Client,
  { userId, guildId, itemId }: { userId: string; guildId: string; itemId: string },
): Promise<number> {
  if (!client.shopTransactionsCollection) return 0;
  const agg = await client.shopTransactionsCollection
    .aggregate<{ _id: null; total: number }>([
      { $match: { userId, guildId, itemId, createdAt: { $gte: startOfTodayTaipei() } } },
      { $group: { _id: null, total: { $sum: { $ifNull: ["$quantity", 1] } } } },
    ])
    .toArray()
    .catch(() => [] as { _id: null; total: number }[]);
  return agg[0]?.total || 0;
}

// 批次查詢一組 itemId 今日已購數量，回傳 Map<itemId, number>
export async function getTodayBoughtMap(
  client: Client,
  { userId, guildId, itemIds }: { userId: string; guildId: string; itemIds: string[] },
): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (!client.shopTransactionsCollection || !itemIds?.length) return map;
  const rows = await client.shopTransactionsCollection
    .aggregate<{ _id: string; total: number }>([
      {
        $match: {
          userId,
          guildId,
          itemId: { $in: itemIds },
          createdAt: { $gte: startOfTodayTaipei() },
        },
      },
      { $group: { _id: "$itemId", total: { $sum: { $ifNull: ["$quantity", 1] } } } },
    ])
    .toArray()
    .catch(() => [] as { _id: string; total: number }[]);
  for (const r of rows) map.set(r._id, r.total || 0);
  return map;
}
