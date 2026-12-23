import { inviteSystem } from "../../config";
import { removeInvite } from "../../features/invite/inviteCache";
import type { Client, Invite } from "discord.js";

async function syncInviteCache(client: Client, invite: Invite) {
  if (!inviteSystem?.enabled) return;
  await removeInvite(client, invite);
}

export = syncInviteCache;
