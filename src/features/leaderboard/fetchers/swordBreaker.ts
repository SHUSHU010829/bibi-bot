import type { Client } from "discord.js";
import { dungeon } from "../../../config";
import * as swordBreakService from "../../dungeon/swordBreakService";
import type { LeaderboardCtx, LeaderboardResult } from "../types";

// 斷劍王榜：週視窗（每週一結算）或全時累積，統計把「傳說級以上的劍」砍斷的次數。
async function fetchSwordBreaker(
  client: Client,
  { guildId, viewerId, period }: LeaderboardCtx,
): Promise<LeaderboardResult> {
  if (!dungeon?.enabled || !client.swordBreaksCollection) {
    return { rows: [], total: 0, disabled: "🔧 地下城系統尚未啟動！" };
  }

  // 先決定 win，lifetime 由它推回來：這樣 win 在非生涯分支會被收斂成非 null
  const win = period === "all" ? null : swordBreakService.currentWindow();

  const ranking =
    win === null
      ? await swordBreakService.rankLifetime(client, guildId, 10)
      : await swordBreakService.rankByWindow(client, guildId, win, 10);

  const rows = ranking.map((r) => ({
    id: r.userId,
    mention: `<@${r.userId}>`,
    detail: `**${r.breaks.toLocaleString()}** 次`,
  }));

  // 自己若不在 top 10，也算一下名次
  let myRank: number | null = null;
  let myDetail: string | null = null;
  if (viewerId && !rows.some((r) => r.id === viewerId)) {
    const all =
      win === null
        ? await swordBreakService.rankLifetime(client, guildId, 9999)
        : await swordBreakService.rankByWindow(client, guildId, win, 9999);
    const idx = all.findIndex((r) => r.userId === viewerId);
    if (idx >= 0) {
      myRank = idx + 1;
      myDetail = `**${all[idx].breaks.toLocaleString()}** 次`;
    }
  }

  const footer =
    win === null
      ? `生涯累計把 ${swordBreakService.trackedSwordsLabel()} 砍斷的次數（不重置）`
      : `本週 ${win.label} 結算 <t:${Math.floor(win.end.getTime() / 1000)}:R>，斷最多的人封為 ☠️ 斷劍王，遭「亡靈制」詛咒纏身`;

  return {
    rows,
    total: rows.length,
    myRank,
    myDetail,
    footer,
    emptyHint:
      win === null
        ? `📊 還沒有人把傳說級以上的劍砍斷過，先去 /合成 打一把 ${swordBreakService.trackedSwordsLabel()} 再說。`
        : "📊 本週還沒有人斷劍——沒人斷劍就沒有斷劍王，也不會有人被亡靈制詛咒。",
  };
}

export = fetchSwordBreaker;
