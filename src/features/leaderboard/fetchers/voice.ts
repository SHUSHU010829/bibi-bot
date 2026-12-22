import type { Client } from "discord.js";
import { periodMatch } from "../dateFilter";
import type { LeaderboardCtx, LeaderboardResult } from "../types";
import type { VoiceStat } from "../../../types/db";

async function fetchVoice(
  client: Client,
  { guildId, period }: LeaderboardCtx,
): Promise<LeaderboardResult> {
  if (!client.voiceStatsCollection) {
    return { rows: [], total: 0, disabled: "🔧 語音統計尚未啟動" };
  }

  const data = await client.voiceStatsCollection
    .aggregate<{ _id: string; totalMinutes: number }>([
      { $match: { guildId, ...periodMatch<VoiceStat>(period) } },
      {
        $group: {
          _id: "$userId",
          totalMinutes: { $sum: "$durationMinutes" },
        },
      },
      { $sort: { totalMinutes: -1 } },
      { $limit: 10 },
    ])
    .toArray();

  const rows = data.map((u) => {
    const hours = Math.floor(u.totalMinutes / 60);
    const minutes = u.totalMinutes % 60;
    return {
      id: u._id,
      mention: `<@${u._id}>`,
      detail: `**${hours}** 小時 **${minutes}** 分鐘`,
    };
  });

  return {
    rows,
    total: rows.length,
    emptyHint: "📊 目前還沒有語音統計資料",
  };
}

export = fetchVoice;
