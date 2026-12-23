import grantCoins from "../economy/grantCoins";
import { inviteSystem } from "../../config";
import type { Client, Guild, GuildMember } from "discord.js";
import logger = require("../../utils/logger");

const clawbackInviteReward = async (
  client: Client,
  { guild, inviteeId }: { guild: Guild; inviteeId: string },
) => {
  if (!inviteSystem?.enabled) return null;
  if (!client.inviteRecordsCollection) return null;
  if (!guild || !inviteeId) return null;

  const guildId = guild.id;
  const record = await client.inviteRecordsCollection
    .findOne({ guildId, inviteeId })
    .catch(() => null);

  if (!record) return null;
  if (record.status !== "active") return null;

  const clawbackDays = Math.max(0, Number(inviteSystem.clawbackDays || 0));
  const joinedAt = record.joinedAt ? new Date(record.joinedAt).getTime() : 0;
  const elapsedDays = (Date.now() - joinedAt) / (24 * 60 * 60 * 1000);

  if (clawbackDays > 0 && elapsedDays > clawbackDays) {
    await client.inviteRecordsCollection
      .updateOne(
        { _id: record._id },
        { $set: { status: "left", leftAt: new Date() } },
      )
      .catch(() => {});
    return null;
  }

  const amount = Math.max(0, Math.floor(record.rewardGranted || 0));
  let clawback: Awaited<ReturnType<typeof grantCoins>> = null;
  if (amount > 0) {
    let inviterMember: GuildMember | null = null;
    try {
      inviterMember = await guild.members
        .fetch(record.inviterId)
        .catch(() => null);
    } catch {
      // ignore
    }

    clawback = await grantCoins(client, {
      userId: record.inviterId,
      guildId,
      amount: -amount,
      source: "invite_clawback",
      member: inviterMember,
      username: inviterMember?.user?.username,
      meta: { inviteeId, inviteCode: record.inviteCode || null },
    }).catch((e) => {
      logger.error(`[INVITE] clawback grantCoins failed: ${e.message}`);
      return null;
    });
  }

  await client.inviteRecordsCollection
    .updateOne(
      { _id: record._id },
      {
        $set: {
          status: "clawed_back",
          leftAt: new Date(),
          clawedBackAt: new Date(),
          clawedBackAmount: amount,
        },
      },
    )
    .catch(() => {});

  logger.warn(
    `[INVITE] clawback inviter=${record.inviterId} invitee=${inviteeId} -${amount}`
      );

  return clawback;
};

export = clawbackInviteReward;
