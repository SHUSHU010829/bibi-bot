import { inviteSystem } from "../../config";
import { setInviteUses } from "../../features/invite/inviteCache";

async function syncInviteCache(client, invite) {
  if (!inviteSystem?.enabled) return;
  await setInviteUses(client, invite);
}

export = syncInviteCache;
