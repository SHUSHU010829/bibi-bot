import { DateTime } from "luxon";
import type { Client } from "discord.js";
import { stockSystem } from "../../config";

const TZ = stockSystem?.leaderboard?.timezone || stockSystem?.timezone || "Asia/Taipei";

/** 排行榜的時間區間，半開區間 [start, end)。 */
export interface RankWindow {
  start: Date;
  end: Date;
}

/** 已實現損益榜的一列。 */
export interface RankRow {
  userId: string;
  pnl: number;
  trades: number;
}

/** 單一玩家在某區間的成績與名次。 */
export interface MyWindowStats {
  pnl: number;
  trades: number;
  rank: number;
  total: number;
}

// 已實現損益榜：把賣出（sell）與融券回補（short_cover）的 pnl 依玩家加總。
// luxon 的 week 以週一為首，回傳 JS Date。
function currentWeekWindow(): RankWindow {
  const start = DateTime.now().setZone(TZ).startOf("week");
  return { start: start.toJSDate(), end: start.plus({ weeks: 1 }).toJSDate() };
}

function previousWeekWindow(): RankWindow {
  const thisStart = DateTime.now().setZone(TZ).startOf("week");
  return {
    start: thisStart.minus({ weeks: 1 }).toJSDate(),
    end: thisStart.toJSDate(),
  };
}

function rollingWindow(days: number): RankWindow {
  const now = DateTime.now().setZone(TZ);
  return { start: now.minus({ days }).toJSDate(), end: now.plus({ minutes: 1 }).toJSDate() };
}

type PnlGroupRow = { _id: string; pnl: number; trades: number };

// 依 [start, end) 區間內已實現損益加總排序（由多到少）。
async function rankByWindow(
  client: Client,
  guildId: string,
  { start, end, limit = 10 }: RankWindow & { limit?: number },
): Promise<RankRow[]> {
  if (!client?.stockTransactionsCollection) return [];
  const rows = await client.stockTransactionsCollection
    .aggregate<PnlGroupRow>([
      {
        $match: {
          guildId,
          side: { $in: ["sell", "short_cover"] },
          timestamp: { $gte: start, $lt: end },
        },
      },
      {
        $group: {
          _id: "$userId",
          pnl: { $sum: "$pnl" },
          trades: { $sum: 1 },
        },
      },
      { $sort: { pnl: -1, trades: -1 } },
      { $limit: limit },
    ])
    .toArray()
    .catch((): PnlGroupRow[] => []);
  return rows.map((r) => ({ userId: r._id, pnl: r.pnl || 0, trades: r.trades || 0 }));
}

// 查單一玩家在 [start, end) 區間內的已實現損益與名次（不受排行榜前 N 名限制）。
async function myWindowStats(
  client: Client,
  guildId: string,
  userId: string,
  { start, end }: RankWindow,
): Promise<MyWindowStats | null> {
  if (!client?.stockTransactionsCollection) return null;
  const rows = await client.stockTransactionsCollection
    .aggregate<PnlGroupRow>([
      {
        $match: {
          guildId,
          side: { $in: ["sell", "short_cover"] },
          timestamp: { $gte: start, $lt: end },
        },
      },
      {
        $group: {
          _id: "$userId",
          pnl: { $sum: "$pnl" },
          trades: { $sum: 1 },
        },
      },
    ])
    .toArray()
    .catch((): PnlGroupRow[] => []);
  const mine = rows.find((r) => r._id === userId);
  if (!mine) return null;
  const rank = rows.filter((r) => (r.pnl || 0) > (mine.pnl || 0)).length + 1;
  return { pnl: mine.pnl || 0, trades: mine.trades || 0, rank, total: rows.length };
}

async function currentWeekRanking(client: Client, guildId: string, limit = 10): Promise<RankRow[]> {
  return rankByWindow(client, guildId, { ...currentWeekWindow(), limit });
}

async function previousWeekRanking(client: Client, guildId: string, limit = 10): Promise<RankRow[]> {
  return rankByWindow(client, guildId, { ...previousWeekWindow(), limit });
}

export {
  currentWeekWindow,
  previousWeekWindow,
  rollingWindow,
  rankByWindow,
  myWindowStats,
  currentWeekRanking,
  previousWeekRanking,
};
