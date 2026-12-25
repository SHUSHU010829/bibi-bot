import type { Client } from "discord.js";

import { serverId } from "../../config";
import { registerGuildCommands } from "../../features/guildSettings/commandRegistry";
import { isServedGuild } from "../../features/guildSettings/service";
import logger = require("../../utils/logger");

async function registerCommands(client: Client) {
  logger.info("🔄 [COMMAND REGISTRY] Starting command registration...");
  const guildIds = new Set([serverId, ...client.guilds.cache.keys()]);

  for (const guildId of guildIds) {
    if (!isServedGuild(guildId)) continue;
    try {
      await registerGuildCommands(await client.guilds.fetch(guildId));
    } catch (error) {
      logger.error(
        `An error occurred inside the command registry (guild=${guildId}):\n${error}`);
      // DiscordAPIError / HTTPError 都可能帶這兩個欄位，所以維持鴨子型別取用，
      // 不用 instanceof 把其中一種擋掉。
      const apiError = error as {
        rawError?: unknown;
        requestBody?: { json?: unknown };
      };
      if (apiError.rawError) {
        logger.error(
          `Discord API rawError:\n${JSON.stringify(apiError.rawError, null, 2)}`);
      }
      if (apiError.requestBody) {
        logger.error(
          `Request body json (truncated 4000):\n${JSON.stringify(apiError.requestBody.json).slice(0, 4000)}`);
      }
    }
  }
}

export = registerCommands;
