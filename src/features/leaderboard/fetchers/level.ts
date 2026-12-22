import type { Client, Guild, GuildMember, APIInteractionGuildMember } from "discord.js";
import type { WithId } from "mongodb";
import { getLevelProgress } from "../../../utils/levelMath";
import { getTier } from "../../../utils/levelTier";
import { getTwitchSubBonus } from "../../../utils/twitchSubBonus";
import { getServerBoostBonus } from "../../../utils/serverBoostBonus";
import type { LeaderboardCtx, LeaderboardResult } from "../types";
import type { UserLevelsDoc } from "../../../types/db";

type MaybeMember = GuildMember | APIInteractionGuildMember | null | undefined;

function getPersonalMultiplier(member: MaybeMember): number {
  if (!member) return 1;
  // 互動帶來的 APIInteractionGuildMember 的 roles 是字串陣列、沒有 cache，
  // 兩個 bonus 函式自己會擋掉（回倍率 1），這裡不必先分辨是哪一種。
  const gm = member as GuildMember;
  const sub = getTwitchSubBonus(gm);
  const boost = getServerBoostBonus(gm);
  return sub.multiplier * boost.multiplier;
}

function formatMultiplier(mult: number): string {
  return Number.isInteger(mult) ? `${mult}` : `${mult.toFixed(2)}`;
}

async function buildMemberMap(
  guild: Guild | null,
  docs: WithId<UserLevelsDoc>[],
): Promise<Map<string, GuildMember>> {
  const map = new Map<string, GuildMember>();
  if (!guild) return map;
  const missing: string[] = [];
  for (const d of docs) {
    const cached = guild.members.cache.get(d.userId);
    if (cached) map.set(d.userId, cached);
    else missing.push(d.userId);
  }
  if (missing.length > 0) {
    try {
      const fetched = await guild.members.fetch({ user: missing });
      fetched.forEach((m) => map.set(m.id, m));
    } catch {
      /* 部分成員可能已離開伺服器，忽略 */
    }
  }
  return map;
}

// 等級榜只有 all（全時）；period 參數忽略。
async function fetchLevel(
  client: Client,
  { guild, guildId, viewerId, viewerMember }: LeaderboardCtx,
): Promise<LeaderboardResult> {
  if (!client.userLevelsCollection) {
    return { rows: [], total: 0, disabled: "🔧 等級系統尚未啟動" };
  }

  const total = await client.userLevelsCollection.countDocuments({ guildId });
  if (total === 0) {
    return {
      rows: [],
      total: 0,
      emptyHint: "📊 還沒有人累積等級資料～",
    };
  }

  const docs = await client.userLevelsCollection
    .find({ guildId })
    .sort({ totalXp: -1 })
    .limit(10)
    .toArray();
  const memberMap = await buildMemberMap(guild, docs);

  const rows = docs.map((d) => {
    const prog = getLevelProgress(d.totalXp);
    const tier = getTier(prog.level);
    const member = memberMap.get(d.userId);
    const mult = getPersonalMultiplier(member);
    const bonus = mult > 1 ? ` ✨x${formatMultiplier(mult)}` : "";
    return {
      id: d.userId,
      mention: `<@${d.userId}>`,
      detail: `${tier.emoji} **Lv.${prog.level}** ・ ${d.totalXp.toLocaleString()} XP${bonus}`,
    };
  });

  // 自己排名（若不在 top 10）
  let myRank: number | null = null;
  let myDetail: string | null = null;
  if (viewerId && !rows.some((r) => r.id === viewerId)) {
    const myDoc = await client.userLevelsCollection.findOne({
      userId: viewerId,
      guildId,
    });
    if (myDoc) {
      myRank =
        (await client.userLevelsCollection.countDocuments({
          guildId,
          totalXp: { $gt: myDoc.totalXp },
        })) + 1;
      const prog = getLevelProgress(myDoc.totalXp);
      const tier = getTier(prog.level);
      const mult = getPersonalMultiplier(viewerMember);
      const bonus = mult > 1 ? ` ✨x${formatMultiplier(mult)}` : "";
      myDetail = `${tier.emoji} Lv.${prog.level} ・ ${myDoc.totalXp.toLocaleString()} XP${bonus}`;
    }
  }

  return { rows, total, myRank, myDetail };
}

export = fetchLevel;
