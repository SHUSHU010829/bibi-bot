import type { Client, GuildMember } from "discord.js";
import { memberCountFormat, memberCountFormatOther } from "../config";
import { channelTargets, isHomeGuild } from "../features/guildSettings/service";
import logger = require("./logger");

/** 成員進出時只更新那個伺服器；開機時沒有 member，全部更新一次。 */
function updateMemberCount(client: Client, member?: GuildMember) {
  for (const { guildId, channelId } of channelTargets(client, "memberCount")) {
    if (member && member.guild.id !== guildId) continue;
    const guild = client.guilds.cache.get(guildId);
    const channel = guild?.channels.cache.get(channelId);
    if (!guild || !channel) continue;

    const format = isHomeGuild(guildId) ? memberCountFormat : memberCountFormatOther;
    channel
      .setName(format.replace("{count}", String(guild.memberCount)))
      .then(() => logger.info(`[SETTING] server user count set successfully!`))
      .catch((error) =>
        logger.error(`user number count cannot set: ${error}`),
      );
  }
}

export = updateMemberCount;
