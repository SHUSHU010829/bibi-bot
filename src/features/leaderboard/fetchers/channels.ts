import type { Client } from "discord.js";
import { periodMatch } from "../dateFilter";
import type { LeaderboardCtx, LeaderboardResult } from "../types";
import type { ChannelActivity } from "../../../types/db";

async function fetchChannels(
  client: Client,
  { guildId, period }: LeaderboardCtx,
): Promise<LeaderboardResult> {
  if (!client.channelActivityCollection) {
    return { rows: [], total: 0, disabled: "🔧 頻道活躍度統計尚未啟動" };
  }

  const data = await client.channelActivityCollection
    .aggregate<{
      _id: string;
      totalMessages: number;
      // $push 會略過沒有這個欄位的文件，所以不會有 undefined 元素。
      allActiveUsers: string[][];
    }>([
      { $match: { guildId, ...periodMatch<ChannelActivity>(period) } },
      {
        $group: {
          _id: "$channelId",
          totalMessages: { $sum: "$messageCount" },
          allActiveUsers: { $push: "$activeUsers" },
        },
      },
      { $sort: { totalMessages: -1 } },
      { $limit: 10 },
    ])
    .toArray();

  const rows = data.map((c) => {
    const uniqueUsers = new Set(c.allActiveUsers.flat()).size;
    return {
      id: c._id,
      mention: `<#${c._id}>`,
      detail: `**${c.totalMessages.toLocaleString()}** 則訊息 ・ **${uniqueUsers}** 位活躍用戶`,
    };
  });

  return {
    rows,
    total: rows.length,
    emptyHint: "📊 目前還沒有頻道統計資料",
  };
}

export = fetchChannels;
