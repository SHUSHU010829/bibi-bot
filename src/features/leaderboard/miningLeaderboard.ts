// 挖礦排行的多維度資料層：次數 / 市值 / 鑽石。
// 同時供 /排行榜 的 fetcher 與 Dashboard HTTP API 取用，確保兩邊口徑一致。

import type { Client } from "discord.js";
import { mining } from "../../config";
import * as rankService from "../mining/rankService";
import type { RankRow } from "../mining/rankService";

export function priceOf(ore: string): number {
  return (mining?.ores as Record<string, { price?: number } | undefined>)?.[ore]?.price || 0;
}

// 依挖礦「數量」排名（包裝 rankService，支援 today/week/month/all）。
export async function byCount(
  client: Client,
  guildId: string,
  period: string = "week",
  limit = 10,
): Promise<RankRow[]> {
  const { start, end } = rankService.periodWindow(period);
  return rankService.rankByWindow(client, guildId, { start, end, limit });
}

export interface MiningValueRow {
  userId: string;
  value: number;
  count: number;
}

// 依挖礦「市值」排名（qty × 礦石單價加總）。
export async function byValue(
  client: Client,
  guildId: string,
  period: string = "week",
  limit = 10,
): Promise<MiningValueRow[]> {
  if (!client?.mineLogsCollection) return [];
  const { start, end } = rankService.periodWindow(period);
  const rows = await client.mineLogsCollection
    .aggregate<{ _id: { user: string; ore: string }; qty: number; c: number }>([
      { $match: { guild_id: guildId, ts: { $gte: start, $lt: end } } },
      {
        $group: {
          _id: { user: "$user_id", ore: "$ore" },
          qty: { $sum: "$qty" },
          c: { $sum: 1 },
        },
      },
    ])
    .toArray()
    .catch(() => [] as { _id: { user: string; ore: string }; qty: number; c: number }[]);

  const agg = new Map<string, { value: number; count: number }>();
  for (const r of rows) {
    const cur = agg.get(r._id.user) || { value: 0, count: 0 };
    cur.value += r.qty * priceOf(r._id.ore);
    cur.count += r.c;
    agg.set(r._id.user, cur);
  }
  return [...agg.entries()]
    .map(([userId, v]) => ({ userId, value: v.value, count: v.count }))
    .sort((a, b) => b.value - a.value || b.count - a.count)
    .slice(0, limit);
}

export interface MiningDiamondRow {
  userId: string;
  diamonds: number;
}

// 依累計挖到的鑽石數排名（全時，取自 miningProfile.lifetime_ore.diamond）。
export async function byDiamond(
  client: Client,
  guildId: string,
  limit = 10,
): Promise<MiningDiamondRow[]> {
  if (!client?.miningProfilesCollection) return [];
  const rows = await client.miningProfilesCollection
    .find(
      { guildId, "lifetime_ore.diamond": { $gt: 0 } },
      { projection: { userId: 1, "lifetime_ore.diamond": 1 } },
    )
    .sort({ "lifetime_ore.diamond": -1 })
    .limit(limit)
    .toArray()
    .catch(() => []);
  return rows.map((r) => ({
    userId: r.userId,
    diamonds: r.lifetime_ore?.diamond || 0,
  }));
}
