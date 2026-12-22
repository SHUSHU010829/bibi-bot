// 稱號收藏排行：依 UserLevels.gameTitles 陣列長度排名（全時）。
// 同時供 /排行榜 fetcher 與 Dashboard HTTP API 取用。

import type { Client } from "discord.js";

export interface TitleCountRow {
  userId: string;
  titleCount: number;
}

export async function topByTitleCount(
  client: Client,
  guildId: string,
  limit = 10,
): Promise<TitleCountRow[]> {
  if (!client?.userLevelsCollection) return [];
  const rows = await client.userLevelsCollection
    .aggregate<TitleCountRow>([
      { $match: { guildId, gameTitles: { $exists: true, $ne: [] } } },
      {
        $project: {
          userId: 1,
          titleCount: { $size: { $ifNull: ["$gameTitles", []] } },
        },
      },
      { $match: { titleCount: { $gt: 0 } } },
      { $sort: { titleCount: -1 } },
      { $limit: limit },
    ])
    .toArray()
    .catch(() => [] as TitleCountRow[]);
  return rows.map((r) => ({ userId: r.userId, titleCount: r.titleCount }));
}
