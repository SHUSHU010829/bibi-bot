import { DateTime } from "luxon";
import type { Client } from "discord.js";
import { mining } from "../../config";

const TZ: string = mining.weeklyRank?.timezone || "Asia/Taipei";

export interface DateWindow {
  start: Date;
  end: Date;
}

export interface RankRow {
  userId: string;
  total: number;
  count: number;
}

// 本週 / 上週的起訖（luxon 的 week 以週一為首）。回傳 JS Date。
export function currentWeekWindow(): DateWindow {
  const start = DateTime.now().setZone(TZ).startOf("week");
  return { start: start.toJSDate(), end: start.plus({ weeks: 1 }).toJSDate() };
}

export function previousWeekWindow(): DateWindow {
  const thisStart = DateTime.now().setZone(TZ).startOf("week");
  return {
    start: thisStart.minus({ weeks: 1 }).toJSDate(),
    end: thisStart.toJSDate(),
  };
}

export type RankPeriod = "today" | "week" | "month" | "all";

// 將 period（today / week / month / all）換算成 mineLogs.ts 用的 [start, end) Date 視窗。
export function periodWindow(period: RankPeriod | string | null | undefined): DateWindow {
  const now = DateTime.now().setZone(TZ);
  switch (period) {
    case "today": {
      const start = now.startOf("day");
      return { start: start.toJSDate(), end: start.plus({ days: 1 }).toJSDate() };
    }
    case "month": {
      const start = now.startOf("month");
      return { start: start.toJSDate(), end: start.plus({ months: 1 }).toJSDate() };
    }
    case "all":
      return { start: new Date(0), end: now.plus({ years: 1 }).toJSDate() };
    case "week":
    default:
      return currentWeekWindow();
  }
}

// 依 mineLogs 在 [start, end) 區間內、依 qty 加總每位玩家的挖礦量，由多到少排序。
export async function rankByWindow(
  client: Client,
  guildId: string,
  { start, end, limit = 10 }: DateWindow & { limit?: number },
): Promise<RankRow[]> {
  if (!client?.mineLogsCollection) return [];
  const rows = await client.mineLogsCollection
    .aggregate<{ _id: string; total: number; count: number }>([
      { $match: { guild_id: guildId, ts: { $gte: start, $lt: end } } },
      {
        $group: {
          _id: "$user_id",
          total: { $sum: "$qty" },
          count: { $sum: 1 },
        },
      },
      { $sort: { total: -1, count: -1 } },
      { $limit: limit },
    ])
    .toArray()
    .catch(() => []);
  return rows.map((r) => ({ userId: r._id, total: r.total, count: r.count }));
}

export async function currentWeekRanking(
  client: Client,
  guildId: string,
  limit = 10,
): Promise<RankRow[]> {
  return rankByWindow(client, guildId, { ...currentWeekWindow(), limit });
}

export async function previousWeekRanking(
  client: Client,
  guildId: string,
  limit = 10,
): Promise<RankRow[]> {
  return rankByWindow(client, guildId, { ...previousWeekWindow(), limit });
}

// 統計 [start, end) 區間內，全服某礦石的挖礦掉落總量（從 mineLogs 聚合）。
export async function oreTotalInRange(
  client: Client,
  guildId: string,
  ore: string,
  { start, end }: DateWindow,
): Promise<number> {
  if (!client?.mineLogsCollection) return 0;
  const rows = await client.mineLogsCollection
    .aggregate<{ _id: null; total: number }>([
      { $match: { guild_id: guildId, ore, ts: { $gte: start, $lt: end } } },
      { $group: { _id: null, total: { $sum: "$qty" } } },
    ])
    .toArray()
    .catch(() => []);
  return rows[0]?.total || 0;
}
