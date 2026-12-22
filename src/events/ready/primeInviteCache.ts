import "colors";
import { inviteSystem } from "../../config";
import { primeCache } from "../../features/invite/inviteCache";

async function primeInviteCache(client) {
  if (!inviteSystem?.enabled) return;
  for (const guild of client.guilds.cache.values()) {
    await primeCache(client, guild).catch((e) =>
      console.log(`[INVITE] primeCache failed for ${guild.id}: ${e.message}`.red)
    );
  }
}

export = primeInviteCache;
