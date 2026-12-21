// @ts-check
const { DateTime } = require("luxon");
const { stockSystem } = require("../../config");

const TZ = stockSystem?.leaderboard?.timezone || stockSystem?.timezone || "Asia/Taipei";

// 已實現損益榜：把賣出（sell）與融券回補（short_cover）的 pnl 依玩家加總。
// luxon 的 week 以週一為首，回傳 JS Date。
function currentWeekWindow() {
  const start = DateTime.now().setZone(TZ).startOf("week");
  return { start: start.toJSDate(), end: start.plus({ weeks: 1 }).toJSDate() };
}

function previousWeekWindow() {
  const thisStart = DateTime.now().setZone(TZ).startOf("week");
  return {
    start: thisStart.minus({ weeks: 1 }).toJSDate(),
    end: thisStart.toJSDate(),
  };
}

function rollingWindow(days) {
  const now = DateTime.now().setZone(TZ);
  return { start: now.minus({ days }).toJSDate(), end: now.plus({ minutes: 1 }).toJSDate() };
}

// 依 [start, end) 區間內已實現損益加總排序（由多到少）。
async function rankByWindow(client, guildId, { start, end, limit = 10 }) {
  if (!client?.stockTransactionsCollection) return [];
  const rows = await client.stockTransactionsCollection
    .aggregate([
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
    .catch(() => []);
  return rows.map((r) => ({ userId: r._id, pnl: r.pnl || 0, trades: r.trades || 0 }));
}

// 查單一玩家在 [start, end) 區間內的已實現損益與名次（不受排行榜前 N 名限制）。
async function myWindowStats(client, guildId, userId, { start, end }) {
  if (!client?.stockTransactionsCollection) return null;
  const rows = await client.stockTransactionsCollection
    .aggregate([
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
    .catch(() => []);
  const mine = rows.find((r) => r._id === userId);
  if (!mine) return null;
  const rank = rows.filter((r) => (r.pnl || 0) > (mine.pnl || 0)).length + 1;
  return { pnl: mine.pnl || 0, trades: mine.trades || 0, rank, total: rows.length };
}

async function currentWeekRanking(client, guildId, limit = 10) {
  return rankByWindow(client, guildId, { ...currentWeekWindow(), limit });
}

async function previousWeekRanking(client, guildId, limit = 10) {
  return rankByWindow(client, guildId, { ...previousWeekWindow(), limit });
}

module.exports = {
  currentWeekWindow,
  previousWeekWindow,
  rollingWindow,
  rankByWindow,
  myWindowStats,
  currentWeekRanking,
  previousWeekRanking,
};
