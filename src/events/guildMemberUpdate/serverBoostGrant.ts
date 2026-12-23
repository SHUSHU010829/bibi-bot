import { levelSystem } from "../../config";
import grantXp = require("../../features/leveling/grantXp");
import { errStack } from "../../utils/errorInfo";
import type { Client, GuildMember, PartialGuildMember } from "discord.js";
import logger = require("../../utils/logger");

async function serverBoostGrant(
  client: Client,
  oldMember: GuildMember | PartialGuildMember,
  newMember: GuildMember,
) {
  try {
    const cfg = levelSystem?.serverBoostBonus;
    if (!levelSystem?.enabled) return;
    if (!cfg?.enabled) return;
    if (!cfg?.grantOnBoost || cfg.grantOnBoost <= 0) return;
    if (!client.userLevelsCollection) return;
    if (!client.levelTransactionsCollection) return;

    const newPremium = newMember?.premiumSince
      ? newMember.premiumSince.toISOString()
      : null;
    if (!newPremium) return;

    const oldPremium = oldMember?.premiumSince
      ? oldMember.premiumSince.toISOString()
      : null;
    if (oldPremium === newPremium) return;

    // 用 premiumSince 當去重鍵：同一次加成不會重複發 XP
    const existing = await client.levelTransactionsCollection.findOne(
      {
        userId: newMember.id,
        guildId: newMember.guild.id,
        source: "boost",
        "meta.premiumSince": newPremium,
      },
      { projection: { _id: 1 } },
    );
    if (existing) return;

    const result = await grantXp(client, {
      userId: newMember.id,
      guildId: newMember.guild.id,
      username: newMember.user.username,
      avatarHash: newMember.user.avatar,
      amount: cfg.grantOnBoost,
      source: "boost",
      counterField: "xpFromBoost",
      member: newMember,
      meta: { premiumSince: newPremium },
    });

    if (result) {
      logger.info(
        `[BOOST] ${newMember.user.username} 加成伺服器 (+${cfg.grantOnBoost} XP) Lv.${result.before} → Lv.${result.after}`
          );
    }
  } catch (error) {
    logger.error(`serverBoostGrant:\n${error}\n${errStack(error)}`);
  }
}

export = serverBoostGrant;
