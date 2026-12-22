import type { Client } from "discord.js";
import { periodMatch } from "../dateFilter";
import type { LeaderboardCtx, LeaderboardResult } from "../types";
import type { MessageStat } from "../../../types/db";

async function fetchMessages(
  client: Client,
  { guildId, period }: LeaderboardCtx,
): Promise<LeaderboardResult> {
  if (!client.messageStatsCollection) {
    return { rows: [], total: 0, disabled: "🔧 訊息統計尚未啟動" };
  }

  const data = await client.messageStatsCollection
    .aggregate<{ _id: string; totalMessages: number }>([
      { $match: { guildId, ...periodMatch<MessageStat>(period) } },
      {
        $group: {
          _id: "$userId",
          totalMessages: { $sum: "$messageCount" },
        },
      },
      { $sort: { totalMessages: -1 } },
      { $limit: 10 },
    ])
    .toArray();

  const rows = data.map((u) => ({
    id: u._id,
    mention: `<@${u._id}>`,
    detail: `**${u.totalMessages.toLocaleString()}** 則訊息`,
  }));

  return {
    rows,
    total: rows.length,
    emptyHint: "📊 目前還沒有訊息統計資料",
  };
}

export = fetchMessages;
