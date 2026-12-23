import type { Client } from "discord.js";
import { serverId, memberCountChannelId, memberCountFormat } from "../config";
import logger = require("./logger");

function updateMemberCount(client: Client) {
  if (!serverId) return;
  const guild = client.guilds.cache.get(serverId);
  if (!guild) return;
  const memberCountChannel = guild.channels.cache.get(memberCountChannelId);
  if (!memberCountChannel) return;

  const channelName = memberCountFormat.replace("{count}", String(guild.memberCount));

  memberCountChannel
    .setName(channelName)
    .then(() => logger.info(`[SETTING] server user count set successfully!`))
    .catch((error) =>
      logger.error(`user number count cannot set: ${error}`),
    );
}

export = updateMemberCount;
