import "colors";
import { inviteSystem } from "../../config";
import { primeCache } from "../../features/invite/inviteCache";

async function primeInviteCache(client, guild) {
  if (!inviteSystem?.enabled) return;
  if (!guild) return;
  await primeCache(client, guild).catch((e) =>
    console.log(`[INVITE] guildCreate primeCache failed for ${guild.id}: ${e.message}`.red)
  );
}

export = primeInviteCache;
