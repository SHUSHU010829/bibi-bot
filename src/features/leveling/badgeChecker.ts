import type { Client, SendableChannels } from "discord.js";
import type { WithId } from "mongodb";
import { BADGES } from "./badgeDefinitions";
import type { Badge } from "./badgeDefinitions";
import type { UserLevelsDoc } from "../../types/db";
import logger = require("../../utils/logger");

interface BadgeCheckOpts {
  /** 為 true 且有 channel 時直接送公告（向後相容的舊用法）。 */
  announce?: boolean;
  channel?: SendableChannels | null;
}

/**
 * 檢查 user doc 是否符合某些徽章解鎖條件，atomic 加入 doc.badges。
 * 回傳 newlyUnlocked 陣列（badge 物件），由呼叫端決定是否要公告。
 */
async function checkBadges(
  client: Client,
  userDoc: WithId<UserLevelsDoc> | null | undefined,
  opts: BadgeCheckOpts = {},
): Promise<Badge[]> {
  if (!userDoc) return [];
  if (!client.userLevelsCollection) return [];

  const owned = new Set(userDoc.badges || []);
  const newlyUnlocked: Badge[] = [];

  for (const badge of BADGES) {
    if (owned.has(badge.id)) continue;
    try {
      if (badge.check(userDoc)) {
        newlyUnlocked.push(badge);
      }
    } catch {
      // 單個徽章 check 出錯不影響其他
    }
  }

  if (newlyUnlocked.length === 0) return [];

  await client.userLevelsCollection.updateOne(
    { _id: userDoc._id },
    { $addToSet: { badges: { $each: newlyUnlocked.map((b) => b.id) } } }
  );

  logger.info(
    `[BADGE] ${userDoc.username} 解鎖 ${newlyUnlocked.length} 個徽章: ${newlyUnlocked.map((b) => b.id).join(", ")}`);

  if (opts.announce && opts.channel) {
    const lines = newlyUnlocked
      .map((b) => `${b.emoji} **${b.name}** — ${b.description}`)
      .join("\n");
    opts.channel
      .send({
        content: `🎉 <@${userDoc.userId}> 解鎖了新徽章！\n${lines}`,
      })
      .catch(() => {});
  }

  return newlyUnlocked;
}

export = checkBadges;
