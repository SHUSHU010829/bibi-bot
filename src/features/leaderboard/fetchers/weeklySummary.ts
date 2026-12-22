import type { Client } from "discord.js";
import * as weeklySummary from "../weeklySummary";
import type { LeaderboardCtx, LeaderboardResult } from "../types";

// 週報複合榜：挖礦數量 / 礦石市值 / 稱號收藏 各 Top 3，回傳 sections 給 render。
async function fetchWeeklySummary(
  client: Client,
  { guildId }: LeaderboardCtx,
): Promise<LeaderboardResult> {
  const { sections, footer } = await weeklySummary.sections(client, guildId, 3);
  return { sections, footer };
}

export = fetchWeeklySummary;
