import type { Client, SendableChannels, User } from "discord.js";
import { farming } from "../../config";
import { guildChannelId } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");

/** 農場公告只讀結果的這幾個欄位；各公告看的欄位不同，全部選填 */
interface FarmAnnouncementResult {
  ok?: boolean;
  crop?: string | null;
  cropDef?: { emoji?: string; name?: string };
  bonusDrops?: Array<{ kind: string; amount: number }>;
  monster?: { monsterEmoji?: string; monsterName?: string };
  won?: boolean;
  coinsGained?: number;
  weaponBroke?: boolean;
  flavor?: string | null;
}

export async function sendFarmAnnouncement(
  client: Client,
  guildId: string,
  fallbackChannel: SendableChannels | null | undefined,
  content: string,
): Promise<void> {
  const channelId = guildChannelId(guildId, "farm");
  try {
    if (channelId) {
      const fetched = await client.channels.fetch(channelId).catch(() => null);
      if (fetched?.isTextBased()) {
        // isTextBased() 窄化後仍含沒有 send() 的 PartialGroupDMChannel
        await (fetched as SendableChannels).send({
          content,
          allowedMentions: { parse: ["users"] },
        });
        return;
      }
    }
    if (fallbackChannel?.isTextBased?.()) {
      await fallbackChannel.send({ content, allowedMentions: { parse: ["users"] } });
    }
  } catch (e) {
    logger.warn(`農場公告失敗：${(e as Error)?.message || e}`);
  }
}

export function buildHarvestAnnouncement({
  user,
  result,
}: {
  user: User | string;
  result?: FarmAnnouncementResult | null;
}): string | null {
  if (!result?.ok) return null;
  const def = result.cropDef || {};
  const isRare = result.crop === "black_rose";
  if (!isRare) return null;

  const lines = [
    `🌹✨ **${user}** 在自家農場收成了傳說中的 **${def.emoji || ""} ${def.name || "黑玫瑰"}**！`,
  ];
  for (const drop of result.bonusDrops || []) {
    if (drop.kind === "fragment") lines.push(`✨ 額外掉落：傳說碎片 ×${drop.amount}`);
    if (drop.kind === "rare_bait") lines.push(`✨ 額外掉落：稀有魚餌 ×${drop.amount}`);
  }
  return lines.join("\n");
}

export function buildDefendAnnouncement({
  user,
  result,
}: {
  user: User | string;
  result?: FarmAnnouncementResult | null;
}): string | null {
  if (!result?.ok) return null;
  const m = result.monster || {};
  if (result.won) {
    return `🛡️ **${user}** 擊退了入侵農場的 **${m.monsterEmoji || "👾"} ${m.monsterName || "怪物"}**！` +
      ((result.coinsGained || 0) > 0 ? `（戰利品 +${result.coinsGained} 幣）` : "");
  }
  return `💀 **${user}** 的農場被 **${m.monsterEmoji || "👾"} ${m.monsterName || "怪物"}** 攻陷，作物全毀！` +
    (result.weaponBroke ? "（武器也斷了 💥）" : "");
}

export function buildTrapAnnouncement({
  user,
  result,
}: {
  user: User | string;
  result?: FarmAnnouncementResult | null;
}): string | null {
  if (!result?.ok) return null;
  const m = result.monster || {};
  const mTag = `${m.monsterEmoji || "👾"} ${m.monsterName || "怪物"}`;
  if (result.won) {
    return `🪤 **${user}** 體力耗盡只能擺陷阱…結果還真把 **${mTag}** 逼退了！` +
      ((result.coinsGained || 0) > 0 ? `（撿到 +${result.coinsGained} 幣）` : "");
  }
  const flavor = result.flavor ? `\n-# ${result.flavor}` : "";
  return `🪤 **${user}** 沒體力只好擺陷阱…可惜沒派上用場，作物全毀了 🥲${flavor}`;
}
