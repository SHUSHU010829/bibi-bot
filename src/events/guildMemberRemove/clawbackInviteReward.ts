import { inviteSystem } from "../../config";
import clawbackInviteRewardService = require("../../features/invite/clawbackInviteReward");
import type { Client, GuildMember } from "discord.js";

async function clawbackInviteReward(client: Client, member: GuildMember) {
  if (!inviteSystem?.enabled) return;
  if (!member?.guild) return;
  if (inviteSystem.ignoreBots && member.user?.bot) return;

  await clawbackInviteRewardService(client, {
    guild: member.guild,
    inviteeId: member.id,
  });
}

export = clawbackInviteReward;
