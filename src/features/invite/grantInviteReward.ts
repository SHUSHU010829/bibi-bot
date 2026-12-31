import grantCoins from "../economy/grantCoins";
import { inviteSystem } from "../../config";
import {
  computeReward,
  countActiveInvites,
  countTodayRewardedInvites,
  getDailyCap,
} from "./rewardFormula";
import { isTownLive } from "../town/access";
import type { Client, Guild, GuildMember, User } from "discord.js";
import logger = require("../../utils/logger");

/** export = 不能與其他 export 並存，所以這個 input 型別不對外 export。 */
interface GrantInviteRewardInput {
  guild: Guild;
  inviter: User;
  invitee: User;
  inviteCode?: string | null;
}

const grantInviteReward = async (
  client: Client,
  { guild, inviter, invitee, inviteCode }: GrantInviteRewardInput,
) => {
  if (!inviteSystem?.enabled) return null;
  if (!client.inviteRecordsCollection) return null;
  if (!guild || !inviter || !invitee) return null;

  const guildId = guild.id;
  const inviterId = inviter.id;
  const inviteeId = invitee.id;

  if (inviterId === inviteeId) return null;

  const existing = await client.inviteRecordsCollection
    .findOne({ guildId, inviteeId })
    .catch(() => null);
  if (existing) {
    logger.warn(
      `[INVITE] ${inviteeId} 已有邀請紀錄 (status=${existing.status})，不重複發獎`
        );
    return null;
  }

  const activeCount = await countActiveInvites(client, guildId, inviterId);
  // 開鎮後邀請人改成朋友留下來才分期領，加入當下不發
  const stayPlan = isTownLive();
  const baseAmount = stayPlan ? 0 : computeReward(activeCount);

  const dailyCap = getDailyCap();
  let cappedByDaily = false;
  if (!stayPlan && dailyCap > 0) {
    const todayCount = await countTodayRewardedInvites(
      client,
      guildId,
      inviterId,
    );
    if (todayCount >= dailyCap) {
      cappedByDaily = true;
    }
  }

  const amount = cappedByDaily ? 0 : baseAmount;

  let inviterMember: GuildMember | null = null;
  try {
    inviterMember = await guild.members.fetch(inviterId).catch(() => null);
  } catch {
    // ignore
  }

  let granted: Awaited<ReturnType<typeof grantCoins>> = null;
  if (amount > 0) {
    granted = await grantCoins(client, {
      userId: inviterId,
      guildId,
      amount,
      source: "invite_reward",
      member: inviterMember,
      username: inviterMember?.user?.username || inviter.username,
      avatarHash: inviterMember?.user?.avatar || inviter.avatar,
      meta: { inviteeId, inviteCode },
    }).catch((e) => {
      logger.error(`[INVITE] grantCoins failed: ${e.message}`);
      return null;
    });
  }

  await client.inviteRecordsCollection
    .insertOne({
      guildId,
      inviterId,
      inviteeId,
      inviteCode: inviteCode || null,
      joinedAt: new Date(),
      leftAt: null,
      status: "active",
      rewardGranted: granted?.granted || 0,
      activeCountBefore: activeCount,
      cappedByDaily,
      ...(stayPlan ? { plan: 2 as const } : {}),
      clawedBackAt: null,
    })
    .catch((e) => {
      logger.error(`[INVITE] insert record failed: ${e.message}`);
    });

  if (cappedByDaily) {
    logger.warn(
      `[INVITE] ${inviter.username || inviterId} 邀請 ${invitee.username || inviteeId}（第 ${activeCount + 1} 人）今日已達上限 ${dailyCap}，不發獎`
        );
  } else {
    logger.info(
      `[INVITE] ${inviter.username || inviterId} 邀請 ${invitee.username || inviteeId} 加入（第 ${activeCount + 1} 人）+${granted?.granted || amount}`
        );
  }

  let welcomeGranted = 0;
  const welcomeAmount = Math.max(
    0,
    Math.floor(inviteSystem.inviteeWelcomeBonus || 0),
  );
  if (welcomeAmount > 0) {
    const inviteeMember = guild.members?.cache?.get(inviteeId) || null;
    const w = await grantCoins(client, {
      userId: inviteeId,
      guildId,
      amount: welcomeAmount,
      source: "invite_welcome",
      member: inviteeMember,
      username: inviteeMember?.user?.username || invitee.username,
      avatarHash: inviteeMember?.user?.avatar || invitee.avatar,
      meta: { inviterId, inviteCode },
    }).catch((e) => {
      logger.warn(
        `[INVITE] invitee welcome grantCoins failed: ${e.message}`);
      return null;
    });
    welcomeGranted = w?.granted || 0;
    logger.info(
      `[INVITE] 被邀請者 ${invitee.username || inviteeId} 獲得歡迎金 +${welcomeGranted}`
        );
  }

  return {
    inviterReward: granted?.granted || 0,
    activeCount,
    cappedByDaily,
    stayPlan,
    welcomeAmount: welcomeGranted,
  };
};

export = grantInviteReward;
