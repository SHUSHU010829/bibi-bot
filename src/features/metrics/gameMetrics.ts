import type { Client } from "discord.js";
import { DateTime } from "luxon";

import {
  TZ,
  aggregateCasinoEdge,
  aggregateDeposits,
  aggregateFishCirculation,
  aggregateFlow,
  aggregateOreCirculation,
  aggregateWealthMetrics,
  classifySource,
  countActivePlayers,
  getCirculationNow,
  isoDaysAgo,
} from "../economy/economyDashboard";
import { collectTownMetrics } from "./townMetrics";

/** 每個金流來源有幾個人、最大的一個人佔多少；只回數字，不回是誰。 */
async function collectSources(client: Client, guildId: string, fromIso: string, toIso: string) {
  const rows = await client.coinTransactionsCollection
    .aggregate<{
      _id: string;
      minted: number;
      burned: number;
      count: number;
      players: number;
      topMinted: number;
    }>([
      { $match: { guildId, date: { $gte: fromIso, $lte: toIso } } },
      {
        $group: {
          _id: { source: "$source", userId: "$userId" },
          minted: { $sum: { $cond: [{ $gt: ["$amount", 0] }, "$amount", 0] } },
          burned: { $sum: { $cond: [{ $lt: ["$amount", 0] }, { $abs: "$amount" }, 0] } },
          count: { $sum: 1 },
        },
      },
      {
        $group: {
          _id: "$_id.source",
          minted: { $sum: "$minted" },
          burned: { $sum: "$burned" },
          count: { $sum: "$count" },
          players: { $sum: 1 },
          topMinted: { $max: "$minted" },
        },
      },
    ])
    .toArray();

  return rows
    .map((r) => ({
      source: r._id,
      kind: classifySource(r._id),
      minted: r.minted,
      burned: r.burned,
      net: r.minted - r.burned,
      count: r.count,
      players: r.players,
      topPlayerShare: r.minted > 0 ? r.topMinted / r.minted : 0,
    }))
    .sort((a, b) => Math.abs(b.net) - Math.abs(a.net));
}

/** 截至昨天的 N 個完整日，不含今天，天與天才能互相比較。 */
export async function collectGameMetrics(client: Client, guildId: string, days: number) {
  const fromIso = isoDaysAgo(days);
  const toIso = isoDaysAgo(1);
  const from = DateTime.fromISO(fromIso, { zone: TZ }).startOf("day").toJSDate();
  const to = DateTime.fromISO(toIso, { zone: TZ }).endOf("day").toJSDate();

  const [flow, sources, activePlayers, activeYesterday, casino, ore, fish, circulation, wealth, deposits, town] =
    await Promise.all([
      aggregateFlow(client, guildId, fromIso, toIso),
      collectSources(client, guildId, fromIso, toIso),
      countActivePlayers(client, guildId, fromIso, toIso),
      countActivePlayers(client, guildId, toIso, toIso),
      aggregateCasinoEdge(client, guildId, fromIso, toIso),
      aggregateOreCirculation(client, guildId, fromIso, toIso),
      aggregateFishCirculation(client, guildId, fromIso, toIso),
      getCirculationNow(client, guildId),
      aggregateWealthMetrics(client, guildId),
      aggregateDeposits(client, guildId),
      collectTownMetrics(client, guildId, from, to),
    ]);

  // 最富玩家的確切餘額是個人資料，不是分布
  const { richestWallet: _omitted, ...wealthDistribution } = { richestWallet: 0, ...wealth };

  return {
    generatedAt: new Date().toISOString(),
    range: { days, fromIso, toIso, timezone: TZ },
    activePlayers: { range: activePlayers, lastDay: activeYesterday },
    dailyFlow: flow.days,
    sources,
    casino,
    ore,
    fish,
    circulation,
    wealth: wealthDistribution,
    deposits,
    town,
  };
}
