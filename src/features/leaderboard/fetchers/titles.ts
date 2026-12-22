import type { Client } from "discord.js";
import * as titleLeaderboard from "../titleLeaderboard";
import type { LeaderboardCtx, LeaderboardResult } from "../types";

// 稱號收藏榜：依已解鎖稱號數排名（全時）。
async function fetchTitles(
  client: Client,
  { guildId, viewerId }: LeaderboardCtx,
): Promise<LeaderboardResult> {
  if (!client.userLevelsCollection) {
    return { rows: [], total: 0, disabled: "🔧 稱號系統尚未啟動！" };
  }

  const ranking = await titleLeaderboard.topByTitleCount(client, guildId, 10);
  const rows = ranking.map((r) => ({
    id: r.userId,
    mention: `<@${r.userId}>`,
    detail: `**${r.titleCount}** 個稱號`,
  }));

  let myRank: number | null = null;
  let myDetail: string | null = null;
  if (viewerId && !rows.some((r) => r.id === viewerId)) {
    const all = await titleLeaderboard
      .topByTitleCount(client, guildId, 9999)
      .catch(() => [] as titleLeaderboard.TitleCountRow[]);
    const idx = all.findIndex((r) => r.userId === viewerId);
    if (idx >= 0) {
      myRank = idx + 1;
      myDetail = `**${all[idx].titleCount}** 個稱號`;
    }
  }

  return {
    rows,
    total: rows.length,
    myRank,
    myDetail,
    emptyHint: "📊 還沒有人解鎖稱號",
  };
}

export = fetchTitles;
