import { DateTime } from "luxon";
import { inviteSystem } from "../../config";
import type { Client } from "discord.js";

const getTodayStart = () => {
  const tz = inviteSystem?.dailyResetTimezone || "Asia/Taipei";
  return DateTime.now().setZone(tz).startOf("day").toJSDate();
};

export const countTodayRewardedInvites = async (
  client: Client,
  guildId: string,
  inviterId: string,
) => {
  if (!client.inviteRecordsCollection) return 0;
  return client.inviteRecordsCollection
    .countDocuments({
      guildId,
      inviterId,
      joinedAt: { $gte: getTodayStart() },
      rewardGranted: { $gt: 0 },
    })
    .catch(() => 0);
};

export const getDailyCap = () =>
  Math.max(0, Math.floor(inviteSystem?.dailyMaxInvites || 0));

export const computeReward = (activeCount: number) => {
  const base = Math.max(0, Math.floor(inviteSystem?.rewardAmount || 0));
  const step = Math.max(0, Math.floor(inviteSystem?.rewardStep || 0));
  const cap = Math.max(0, Math.floor(inviteSystem?.rewardMax || 0));
  const n = Math.max(0, Math.floor(activeCount || 0));
  const raw = base + step * n;
  return cap > 0 ? Math.min(raw, cap) : raw;
};

export const countActiveInvites = async (
  client: Client,
  guildId: string,
  inviterId: string,
) => {
  if (!client.inviteRecordsCollection) return 0;
  return client.inviteRecordsCollection
    .countDocuments({ guildId, inviterId, status: "active" })
    .catch(() => 0);
};
