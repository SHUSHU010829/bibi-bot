import { inviteSystem } from "../../config";
import { removeInvite } from "../../features/invite/inviteCache";

async function syncInviteCache(client, invite) {
  if (!inviteSystem?.enabled) return;
  await removeInvite(client, invite);
}

export = syncInviteCache;
