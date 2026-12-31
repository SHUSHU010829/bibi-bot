import type { Client, GuildMember, User } from "discord.js";
import { inviteSystem } from "../../config";
import { findUsedInvite } from "../../features/invite/inviteCache";
import grantInviteRewardService = require("../../features/invite/grantInviteReward");
import sendWelcomeNotice = require("../../features/invite/sendWelcome");
import { isTownLive } from "../../features/town/access";
import logger = require("../../utils/logger");

async function grantInviteReward(client: Client, member: GuildMember) {
  if (!member?.guild) return;
  if (member.user?.bot) return;

  let inviter: User | null = null;
  let result: Awaited<ReturnType<typeof grantInviteRewardService>> | null = null;

  if (inviteSystem?.enabled) {
    const minAgeDays = Math.max(0, isTownLive() ? inviteSystem.stay.minAccountAgeDays : Number(inviteSystem.minInviteeAccountAgeDays || 0));
    const ageDays =
      (Date.now() - (member.user?.createdTimestamp || Date.now())) /
      (24 * 60 * 60 * 1000);
    const tooYoung = minAgeDays > 0 && ageDays < minAgeDays;

    if (tooYoung) {
      logger.warn(
        `[INVITE] ${member.user?.username || member.id} 帳號年齡 ${ageDays.toFixed(1)}d < ${minAgeDays}d，略過獎勵`);
    } else {
      const used = await findUsedInvite(client, member.guild, {
        inviteeId: member.id,
      }).catch((e) => {
        logger.error(
          `[INVITE] findUsedInvite error invitee=${member.id}: ${e.message}`);
        return null;
      });

      if (used && !used.vanity && used.inviterId) {
        let fetchedInviter = used.inviter;
        if (!fetchedInviter) {
          const fetched = await member.guild.members.fetch(used.inviterId).catch(() => null);
          fetchedInviter =
            fetched?.user || (await client.users.fetch(used.inviterId).catch(() => null));
        }
        if (fetchedInviter) {
          inviter = fetchedInviter;
          result = await grantInviteRewardService(client, {
            guild: member.guild,
            inviter,
            invitee: member.user,
            inviteCode: used.code,
          });
        }
      }
    }
  }

  await sendWelcomeNotice(client, {
    guild: member.guild,
    member,
    invitee: member.user,
    inviter,
    welcomeAmount: result?.welcomeAmount || 0,
    inviterReward: result?.inviterReward || 0,
    activeCount: result?.activeCount || 0,
    cappedByDaily: !!result?.cappedByDaily,
    stayPlan: !!result?.stayPlan,
  }).catch((e) =>
    logger.error(`[INVITE] welcome notice error: ${e.message}`)
  );
}

export = grantInviteReward;
