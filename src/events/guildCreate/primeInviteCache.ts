import { inviteSystem } from "../../config";
import { primeCache } from "../../features/invite/inviteCache";
import type { Client, Guild } from "discord.js";
import logger = require("../../utils/logger");

async function primeInviteCache(client: Client, guild: Guild) {
  if (!inviteSystem?.enabled) return;
  if (!guild) return;
  await primeCache(client, guild).catch((e) =>
    logger.error(`[INVITE] guildCreate primeCache failed for ${guild.id}: ${e.message}`)
  );
}

export = primeInviteCache;
