import "colors";
import { inviteSystem } from "../../config";
import { primeCache } from "../../features/invite/inviteCache";
import type { Client, Guild } from "discord.js";

async function primeInviteCache(client: Client, guild: Guild) {
  if (!inviteSystem?.enabled) return;
  if (!guild) return;
  await primeCache(client, guild).catch((e) =>
    console.log(`[INVITE] guildCreate primeCache failed for ${guild.id}: ${e.message}`.red)
  );
}

export = primeInviteCache;
