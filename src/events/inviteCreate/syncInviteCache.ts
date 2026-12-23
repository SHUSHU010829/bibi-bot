import { inviteSystem } from "../../config";
import { setInviteUses } from "../../features/invite/inviteCache";
import type { Client, Invite } from "discord.js";

async function syncInviteCache(client: Client, invite: Invite) {
  if (!inviteSystem?.enabled) return;
  await setInviteUses(client, invite);
}

export = syncInviteCache;
